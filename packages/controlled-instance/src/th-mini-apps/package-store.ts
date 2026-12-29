import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Readable } from "node:stream";
import { Parser as TarParser } from "tar";
import { atomicWriteJsonSync } from "@task-handoff/core/storage/atomic-write";
import {
  TH_MINI_APP_MANIFEST_FILE,
  ThMiniAppArtifactFileSchema,
  ThMiniAppBackendArtifactRefSchema,
  ThMiniAppDigestSchema,
  ThMiniAppFrontendArtifactRefSchema,
  ThMiniAppPackagePathSchema,
  parseThMiniAppManifest,
  type ThMiniAppArtifactFile,
  type ThMiniAppBackendArtifactRef,
  type ThMiniAppBackendConfig,
  type ThMiniAppFrontendArtifactRef,
  type ThMiniAppManifest,
} from "@task-handoff/th-mini-app-protocol";
import {
  ThMiniAppAppRevisionSchema,
  ThMiniAppFrontendDeliverySchema,
  ThMiniAppPackageErrorCodeSchema,
  ThMiniAppPackageGcInputSchema,
  ThMiniAppPackageGcResultSchema,
  bindThMiniAppRevision,
  type ThMiniAppAppRevision,
  type ThMiniAppFrontendDelivery,
  type ThMiniAppPackageErrorCode,
  type ThMiniAppPackageGcInput,
  type ThMiniAppPackageGcResult,
} from "@task-handoff/protocol/th-mini-app-internal";
import {
  TH_MINI_APP_STORE_MAX_ARCHIVE_BYTES,
  ThMiniAppStoreIngestResultSchema,
  type ThMiniAppStoreIngestResult,
} from "@task-handoff/protocol/th-mini-app-store-internal";

const ARTIFACT_INDEX_SCHEMA_VERSION = 1;

export const DEFAULT_TH_MINI_APP_PACKAGE_LIMITS = {
  maxFiles: 10_000,
  maxFileBytes: 64 * 1024 * 1024,
  maxTotalBytes: 512 * 1024 * 1024,
  maxPathLength: 1_024,
} as const;

export type ThMiniAppPackageLimits = typeof DEFAULT_TH_MINI_APP_PACKAGE_LIMITS;
export type ThMiniAppArtifactKind = "frontend" | "backend";
export type ThMiniAppArtifactRef = ThMiniAppFrontendArtifactRef | ThMiniAppBackendArtifactRef;

export type ThMiniAppStoredArtifact<TKind extends ThMiniAppArtifactKind = ThMiniAppArtifactKind> = {
  ref: TKind extends "frontend" ? ThMiniAppFrontendArtifactRef : ThMiniAppBackendArtifactRef;
  files: ThMiniAppArtifactFile[];
  storedAt: string;
  /** Absolute private directory. Never expose this through a public API. */
  root: string;
};

export type ThMiniAppStoredManifest = {
  digest: string;
  manifest: ThMiniAppManifest;
  storedAt: string;
};

export type ThMiniAppPreparedRevision = {
  projectDigest: string;
  revision: number;
  manifestDigest: string;
  manifest: ThMiniAppManifest;
  frontend: ThMiniAppStoredArtifact<"frontend">;
  backend?: ThMiniAppStoredArtifact<"backend">;
  appRevision: ThMiniAppAppRevision;
};

export type { ThMiniAppFrontendDelivery };

export type ThMiniAppFrontendFile = {
  path: string;
  contentType: string;
  bytes: Buffer;
  artifact: ThMiniAppFrontendArtifactRef;
};

type StoredArtifactIndex = {
  schemaVersion: 1;
  artifact: ThMiniAppArtifactRef;
  files: ThMiniAppArtifactFile[];
  storedAt: string;
};

type StoredManifestIndex = {
  schemaVersion: 1;
  digest: string;
  storedAt: string;
};

export class ThMiniAppPackageError extends Error {
  readonly code: ThMiniAppPackageErrorCode;
  readonly path?: string;
  readonly statusCode: number;

  constructor(code: ThMiniAppPackageErrorCode, message: string, artifactPath?: string, statusCode?: number) {
    super(message);
    this.name = "ThMiniAppPackageError";
    this.code = ThMiniAppPackageErrorCodeSchema.parse(code);
    this.statusCode = statusCode ?? (this.code === "package_too_large" ? 413 : 400);
    if (artifactPath !== undefined) this.path = artifactPath;
  }
}

function digestOfBytes(value: Buffer | string) {
  return `sha256:${crypto.createHash("sha256").update(value).digest("hex")}`;
}

function packageDigest(files: readonly ThMiniAppArtifactFile[]) {
  const hash = crypto.createHash("sha256");
  hash.update("task-handoff:th-mini-app-package:v1\0");
  for (const file of files) hash.update(`${file.path}\0${file.sizeBytes}\0${file.digest}\n`);
  return `sha256:${hash.digest("hex")}`;
}

function digestDirectoryName(digest: string) {
  return ThMiniAppDigestSchema.parse(digest).slice("sha256:".length);
}

const CONTENT_TYPES = new Map([
  [".avif", "image/avif"],
  [".css", "text/css"],
  [".gif", "image/gif"],
  [".html", "text/html"],
  [".htm", "text/html"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript"],
  [".json", "application/json"],
  [".mjs", "text/javascript"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".wasm", "application/wasm"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".xhtml", "application/xhtml+xml"],
]);

function contentTypeForPath(filePath: string) {
  return CONTENT_TYPES.get(path.extname(filePath).toLowerCase()) || "application/octet-stream";
}

function isInside(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function safeRelativePath(relative: string, limits: ThMiniAppPackageLimits) {
  const value = relative.split(path.sep).join("/");
  if (!value || value.length > limits.maxPathLength || value.includes("\0") || value.includes("\\")) {
    throw new ThMiniAppPackageError("unsafe_path", "Package path is empty, too long, or uses unsupported separators.", value);
  }
  if (value.startsWith("/") || /^[a-zA-Z]:/.test(value)) {
    throw new ThMiniAppPackageError("unsafe_path", "Package path must be relative to the package root.", value);
  }
  if (value.split("/").some((segment) => !segment || segment === "." || segment === "..")) {
    throw new ThMiniAppPackageError("unsafe_path", "Package path contains an empty, current, or parent segment.", value);
  }
  return ThMiniAppPackagePathSchema.parse(value);
}

function assertSourceDirectory(sourceDir: string) {
  const resolved = path.resolve(sourceDir);
  const stat = fs.lstatSync(resolved, { throwIfNoEntry: false });
  if (!stat) throw new ThMiniAppPackageError("invalid_package", "Package source must be an accessible directory.", sourceDir);
  if (stat.isSymbolicLink()) throw new ThMiniAppPackageError("symlink", "Package source must not be a symbolic link.", sourceDir);
  if (!stat.isDirectory()) throw new ThMiniAppPackageError("invalid_package", "Package source must be a directory.", sourceDir);
  return fs.realpathSync(resolved);
}

type StoreArchiveEntry = {
  path: string;
  kind: "file" | "directory";
  sizeBytes: number;
};

function writeAllSync(fd: number, chunk: Buffer) {
  let offset = 0;
  while (offset < chunk.length) {
    offset += fs.writeSync(fd, chunk, offset, chunk.length - offset);
  }
}

function archiveEntryKind(type: string) {
  if (type === "File" || type === "OldFile") return "file" as const;
  if (type === "Directory") return "directory" as const;
  if (type === "SymbolicLink" || type === "Link") {
    throw new ThMiniAppPackageError("symlink", "Packages must not contain symbolic links or hard links.");
  }
  throw new ThMiniAppPackageError("non_regular_file", `Unsupported archive entry type ${type}.`);
}

function normalizeArchiveEntryPath(rawPath: string, kind: "file" | "directory", limits: ThMiniAppPackageLimits) {
  if (!rawPath || rawPath.includes("\0") || rawPath.includes("\\")) {
    throw new ThMiniAppPackageError("unsafe_path", "Archive path is empty or uses unsupported separators.", rawPath);
  }
  let value = rawPath;
  while (value.startsWith("./")) value = value.slice(2);
  if (value === "." || !value) {
    if (kind === "directory") return "";
    throw new ThMiniAppPackageError("unsafe_path", "Archive file path is empty.", rawPath);
  }
  if (kind === "directory") value = value.replace(/\/+$/, "");
  else if (value.endsWith("/")) {
    throw new ThMiniAppPackageError("unsafe_path", "Archive file path must not end with a slash.", rawPath);
  }
  if (value.length > limits.maxPathLength) {
    throw new ThMiniAppPackageError("unsafe_path", "Archive path exceeds the maximum length.", value);
  }
  if (value.startsWith("/") || /^[a-zA-Z]:/.test(value)) {
    throw new ThMiniAppPackageError("unsafe_path", "Archive path must be relative to the package root.", value);
  }
  if (value.split("/").some((segment) => !segment || segment === "." || segment === "..")) {
    throw new ThMiniAppPackageError("unsafe_path", "Archive path contains an empty, current, or parent segment.", value);
  }
  return safeRelativePath(value.split("/").join(path.sep), limits);
}

function assertGzipArchive(archivePath: string) {
  const fd = fs.openSync(archivePath, "r");
  try {
    const magic = Buffer.alloc(2);
    const read = fs.readSync(fd, magic, 0, 2, 0);
    if (read !== 2 || magic[0] !== 0x1f || magic[1] !== 0x8b) {
      throw new ThMiniAppPackageError("invalid_package", "Store packages must be gzip-compressed tar archives.");
    }
  } finally {
    fs.closeSync(fd);
  }
}

function inspectStoreArchive(archivePath: string, limits: ThMiniAppPackageLimits): Promise<StoreArchiveEntry[]> {
  return new Promise((resolve, reject) => {
    const input = fs.createReadStream(archivePath);
    const parser = new TarParser({ strict: true, preservePaths: false });
    const entries: StoreArchiveEntry[] = [];
    const seen = new Set<string>();
    const filePaths = new Set<string>();
    let fileCount = 0;
    let totalBytes = 0;
    let settled = false;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      input.destroy();
      const normalized = error instanceof Error ? error : new Error(String(error));
      parser.abort(normalized);
      reject(normalized);
    };
    parser.on("entry", (entry) => {
      try {
        if (settled) return;
        if (entry.invalid) throw new ThMiniAppPackageError("invalid_package", "Archive contains an invalid entry header.", entry.path);
        const kind = archiveEntryKind(entry.type);
        const normalized = normalizeArchiveEntryPath(entry.path, kind, limits);
        if (kind === "directory" && !normalized) {
          entry.resume();
          return;
        }
        const folded = normalized.toLowerCase();
        if (seen.has(folded)) {
          throw new ThMiniAppPackageError("invalid_package", `Archive contains duplicate path ${normalized}.`, normalized);
        }
        seen.add(folded);
        if (kind === "file") {
          if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
            throw new ThMiniAppPackageError("invalid_package", "Archive file size is invalid.", normalized);
          }
          if (fileCount >= limits.maxFiles) {
            throw new ThMiniAppPackageError("too_many_files", `Package contains more than ${limits.maxFiles} files.`);
          }
          if (entry.size > limits.maxFileBytes) {
            throw new ThMiniAppPackageError("file_too_large", `Package file exceeds ${limits.maxFileBytes} bytes.`, normalized);
          }
          totalBytes += entry.size;
          if (totalBytes > limits.maxTotalBytes) {
            throw new ThMiniAppPackageError("package_too_large", `Package exceeds ${limits.maxTotalBytes} bytes.`, normalized);
          }
          fileCount += 1;
          filePaths.add(folded);
        }
        entries.push({ path: normalized, kind, sizeBytes: entry.size });
        entry.resume();
      } catch (error) {
        fail(error);
      }
    });
    parser.on("error", fail);
    parser.on("end", () => {
      if (settled) return;
      for (const filePath of filePaths) {
        const segments = filePath.split("/");
        for (let index = 1; index < segments.length; index += 1) {
          const parent = segments.slice(0, index).join("/");
          if (filePaths.has(parent)) {
            fail(new ThMiniAppPackageError("invalid_package", "Archive contains a file that is also used as a directory.", parent));
            return;
          }
        }
      }
      settled = true;
      resolve(entries);
    });
    input.on("error", fail);
    input.pipe(parser);
  });
}

function extractStoreArchive(
  archivePath: string,
  target: string,
  expectedEntries: readonly StoreArchiveEntry[],
  limits: ThMiniAppPackageLimits,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const input = fs.createReadStream(archivePath);
    const parser = new TarParser({ strict: true, preservePaths: false });
    let index = 0;
    let fd: number | undefined;
    let settled = false;
    const closeFd = () => {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // Closing is best-effort during failure cleanup.
        }
        fd = undefined;
      }
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      closeFd();
      input.destroy();
      const normalized = error instanceof Error ? error : new Error(String(error));
      parser.abort(normalized);
      reject(normalized);
    };
    parser.on("entry", (entry) => {
      try {
        if (settled) return;
        if (entry.invalid) throw new ThMiniAppPackageError("invalid_package", "Archive contains an invalid entry header.", entry.path);
        const kind = archiveEntryKind(entry.type);
        const normalized = normalizeArchiveEntryPath(entry.path, kind, limits);
        if (kind === "directory" && !normalized) {
          entry.resume();
          return;
        }
        const expected = expectedEntries[index];
        index += 1;
        if (!expected || expected.path !== normalized || expected.kind !== kind || expected.sizeBytes !== entry.size) {
          throw new ThMiniAppPackageError("invalid_package", "Archive contents changed during validation.", normalized);
        }
        const destination = path.join(target, ...normalized.split("/"));
        if (destination === target || !isInside(target, destination)) {
          throw new ThMiniAppPackageError("unsafe_path", "Archive entry escapes the staging root.", normalized);
        }
        if (kind === "directory") {
          fs.mkdirSync(destination, { recursive: true, mode: 0o700 });
          entry.resume();
          return;
        }
        fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
        fd = fs.openSync(destination, "wx", 0o600);
        let written = 0;
        entry.on("data", (raw: Buffer | string) => {
          if (settled) return;
          try {
            const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
            written += chunk.length;
            if (written > expected.sizeBytes) {
              throw new ThMiniAppPackageError("invalid_package", "Archive entry contains more data than declared.", normalized);
            }
            writeAllSync(fd!, chunk);
          } catch (error) {
            fail(error);
          }
        });
        entry.on("end", () => {
          if (settled) return;
          try {
            if (written !== expected.sizeBytes) {
              throw new ThMiniAppPackageError("invalid_package", "Archive entry is shorter than declared.", normalized);
            }
            closeFd();
          } catch (error) {
            fail(error);
          }
        });
        entry.on("error", fail);
        entry.resume();
      } catch (error) {
        fail(error);
      }
    });
    parser.on("error", fail);
    parser.on("end", () => {
      if (settled) return;
      try {
        closeFd();
        if (index !== expectedEntries.length) {
          throw new ThMiniAppPackageError("invalid_package", "Archive contains unexpected trailing entries.");
        }
        settled = true;
        resolve();
      } catch (error) {
        fail(error);
      }
    });
    input.on("error", fail);
    input.pipe(parser);
  });
}

function sortedDirectoryEntries(directory: string) {
  return fs.readdirSync(directory, { withFileTypes: true })
    .sort((left, right) => Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)));
}

function copyFileIntoPackage(source: string, destination: string) {
  const input = fs.openSync(source, "r");
  const output = fs.openSync(destination, "wx", 0o600);
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    while (true) {
      const bytesRead = fs.readSync(input, buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      let written = 0;
      while (written < bytesRead) written += fs.writeSync(output, buffer, written, bytesRead - written);
    }
  } finally {
    fs.closeSync(input);
    fs.closeSync(output);
  }
  fs.chmodSync(destination, 0o600);
}

function copyTree(root: string, target: string, limits: ThMiniAppPackageLimits) {
  let fileCount = 0;
  let totalBytes = 0;

  const copyDirectory = (sourceDirectory: string, targetDirectory: string) => {
    for (const entry of sortedDirectoryEntries(sourceDirectory)) {
      const source = path.join(sourceDirectory, entry.name);
      const relative = safeRelativePath(path.relative(root, source), limits);
      const destination = path.join(targetDirectory, entry.name);
      if (!isInside(target, destination)) {
        throw new ThMiniAppPackageError("unsafe_path", "Package entry escapes its staging root.", relative);
      }
      const stat = fs.lstatSync(source);
      if (stat.isSymbolicLink()) throw new ThMiniAppPackageError("symlink", "Packages must not contain symbolic links.", relative);
      if (stat.isDirectory()) {
        fs.mkdirSync(destination, { recursive: true, mode: 0o700 });
        fs.chmodSync(destination, 0o700);
        copyDirectory(source, destination);
        continue;
      }
      if (!stat.isFile() || stat.nlink > 1) {
        throw new ThMiniAppPackageError("non_regular_file", "Packages may contain only regular files and directories without hard links.", relative);
      }
      fileCount += 1;
      if (fileCount > limits.maxFiles) throw new ThMiniAppPackageError("too_many_files", `Package contains more than ${limits.maxFiles} files.`);
      if (stat.size > limits.maxFileBytes) {
        throw new ThMiniAppPackageError("file_too_large", `Package file exceeds ${limits.maxFileBytes} bytes.`, relative);
      }
      totalBytes += stat.size;
      if (totalBytes > limits.maxTotalBytes) {
        throw new ThMiniAppPackageError("package_too_large", `Package exceeds ${limits.maxTotalBytes} bytes.`, relative);
      }
      copyFileIntoPackage(source, destination);
    }
  };

  copyDirectory(root, target);
}

function inspectTree(root: string, limits: ThMiniAppPackageLimits) {
  const files: ThMiniAppArtifactFile[] = [];
  let totalBytes = 0;

  const visit = (directory: string) => {
    for (const entry of sortedDirectoryEntries(directory)) {
      const absolute = path.join(directory, entry.name);
      const relative = safeRelativePath(path.relative(root, absolute), limits);
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) throw new ThMiniAppPackageError("symlink", "Packages must not contain symbolic links.", relative);
      if (stat.isDirectory()) {
        visit(absolute);
        continue;
      }
      if (!stat.isFile() || stat.nlink > 1) {
        throw new ThMiniAppPackageError("non_regular_file", "Packages may contain only regular files and directories without hard links.", relative);
      }
      if (files.length >= limits.maxFiles) {
        throw new ThMiniAppPackageError("too_many_files", `Package contains more than ${limits.maxFiles} files.`);
      }
      if (stat.size > limits.maxFileBytes) {
        throw new ThMiniAppPackageError("file_too_large", `Package file exceeds ${limits.maxFileBytes} bytes.`, relative);
      }
      totalBytes += stat.size;
      if (totalBytes > limits.maxTotalBytes) {
        throw new ThMiniAppPackageError("package_too_large", `Package exceeds ${limits.maxTotalBytes} bytes.`, relative);
      }
      files.push(ThMiniAppArtifactFileSchema.parse({
        path: relative,
        sizeBytes: stat.size,
        digest: digestOfBytes(fs.readFileSync(absolute)),
      }));
    }
  };

  visit(root);
  files.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
  return { files, totalBytes };
}

function inspectArtifactRef(kind: "frontend", files: readonly ThMiniAppArtifactFile[], totalBytes: number): ThMiniAppFrontendArtifactRef;
function inspectArtifactRef(kind: "backend", files: readonly ThMiniAppArtifactFile[], totalBytes: number): ThMiniAppBackendArtifactRef;
function inspectArtifactRef(kind: ThMiniAppArtifactKind, files: readonly ThMiniAppArtifactFile[], totalBytes: number): ThMiniAppArtifactRef {
  const value = { kind, digest: packageDigest(files), sizeBytes: totalBytes, fileCount: files.length };
  return kind === "frontend"
    ? ThMiniAppFrontendArtifactRefSchema.parse(value)
    : ThMiniAppBackendArtifactRefSchema.parse(value);
}

function assertFrontendFiles(manifest: ThMiniAppManifest, files: readonly ThMiniAppArtifactFile[]) {
  const { entry, pages } = manifest.frontend;
  if (manifest.icon && !files.some((file) => `frontend/${file.path}` === manifest.icon)) {
    throw new ThMiniAppPackageError("missing_entry", `Icon ${manifest.icon} is missing.`, manifest.icon);
  }
  if (!files.some((file) => file.path === entry)) {
    throw new ThMiniAppPackageError("missing_entry", `Frontend entry ${entry} is missing.`, entry);
  }
  if (!/\.(?:html?|xhtml)$/i.test(entry)) {
    throw new ThMiniAppPackageError("invalid_manifest", "Frontend entry must be an HTML document.", entry);
  }
  for (const page of pages || []) {
    if (!files.some((file) => file.path === page.path)) {
      throw new ThMiniAppPackageError("missing_entry", `Frontend page ${page.path} is missing.`, page.path);
    }
  }
}

function assertBackendFiles(backend: ThMiniAppBackendConfig, files: readonly ThMiniAppArtifactFile[]) {
  if (!files.some((file) => file.path === backend.runtime.entry)) {
    throw new ThMiniAppPackageError("missing_entry", `Backend entry ${backend.runtime.entry} is missing.`, backend.runtime.entry);
  }
  if (!/\.(?:mjs|cjs|js)$/i.test(backend.runtime.entry)) {
    throw new ThMiniAppPackageError("invalid_manifest", "Node backend entry must be a JavaScript module.", backend.runtime.entry);
  }
  for (const dependency of backend.runtime.node?.dependencies || []) {
    const prefix = `${dependency.path}/`;
    if (!files.some((file) => file.path === dependency.path || file.path.startsWith(prefix))) {
      throw new ThMiniAppPackageError(
        "missing_dependency",
        `Declared Node dependency ${dependency.specifier} is missing from the package.`,
        dependency.path,
      );
    }
  }
}

function packageEntry(projectRoot: string, name: string, required: boolean) {
  const candidate = path.join(projectRoot, name);
  const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
  if (!stat) {
    if (required) throw new ThMiniAppPackageError("invalid_package", `Project is missing the ${name}/ directory.`, name);
    return undefined;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new ThMiniAppPackageError("invalid_package", `${name}/ must be a real directory.`, name);
  }
  return candidate;
}

function readProjectManifest(projectRoot: string, limits: ThMiniAppPackageLimits) {
  const manifestPath = path.join(projectRoot, TH_MINI_APP_MANIFEST_FILE);
  const stat = fs.lstatSync(manifestPath, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) {
    throw new ThMiniAppPackageError("invalid_manifest", "Project must contain a regular thapp.json.", TH_MINI_APP_MANIFEST_FILE);
  }
  if (stat.size > limits.maxFileBytes) {
    throw new ThMiniAppPackageError("file_too_large", "Project manifest exceeds the package file limit.", TH_MINI_APP_MANIFEST_FILE);
  }
  const bytes = fs.readFileSync(manifestPath);
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw new ThMiniAppPackageError("invalid_manifest", `Project manifest is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, TH_MINI_APP_MANIFEST_FILE);
  }
  try {
    return { bytes, digest: digestOfBytes(bytes), manifest: parseThMiniAppManifest(raw) };
  } catch (error) {
    throw new ThMiniAppPackageError("invalid_manifest", error instanceof Error ? error.message : String(error), TH_MINI_APP_MANIFEST_FILE);
  }
}

export class ThMiniAppPackageStore {
  private readonly rootDir: string;
  private readonly limits: ThMiniAppPackageLimits;
  private readonly now: () => string;
  private initialized = false;

  constructor(rootDir: string, options: { limits?: Partial<ThMiniAppPackageLimits>; now?: () => string } = {}) {
    this.rootDir = path.resolve(rootDir);
    this.limits = { ...DEFAULT_TH_MINI_APP_PACKAGE_LIMITS, ...options.limits };
    this.now = options.now || (() => new Date().toISOString());
  }

  private init() {
    if (this.initialized) return;
    for (const directory of [
      this.rootDir,
      path.join(this.rootDir, "frontend"),
      path.join(this.rootDir, "backend"),
      path.join(this.rootDir, "manifests"),
      path.join(this.rootDir, "projects"),
      path.join(this.rootDir, "staging"),
      path.join(this.rootDir, "index"),
    ]) {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      fs.chmodSync(directory, 0o700);
    }
    this.initialized = true;
  }

  private packageDir(kind: ThMiniAppArtifactKind, digest: string) {
    return path.join(this.rootDir, kind, digestDirectoryName(digest));
  }

  private artifactIndexFile(kind: ThMiniAppArtifactKind, digest: string) {
    return path.join(this.rootDir, "index", `${kind}-${digestDirectoryName(digest)}.json`);
  }

  private manifestDir(digest: string) {
    return path.join(this.rootDir, "manifests", digestDirectoryName(digest));
  }

  private manifestFile(digest: string) {
    return path.join(this.manifestDir(digest), TH_MINI_APP_MANIFEST_FILE);
  }

  private manifestIndexFile(digest: string) {
    return path.join(this.rootDir, "index", `manifest-${digestDirectoryName(digest)}.json`);
  }

  private storedArtifact(root: string, ref: ThMiniAppArtifactRef, files: ThMiniAppArtifactFile[], storedAt: string): ThMiniAppStoredArtifact {
    return { ref, files, storedAt, root };
  }

  private writeArtifactIndex(artifact: ThMiniAppStoredArtifact) {
    const index: StoredArtifactIndex = {
      schemaVersion: ARTIFACT_INDEX_SCHEMA_VERSION,
      artifact: artifact.ref,
      files: artifact.files,
      storedAt: artifact.storedAt,
    };
    atomicWriteJsonSync(this.artifactIndexFile(artifact.ref.kind, artifact.ref.digest), index);
  }

  private writeManifestIndex(digest: string, storedAt: string) {
    const index: StoredManifestIndex = { schemaVersion: ARTIFACT_INDEX_SCHEMA_VERSION, digest, storedAt };
    atomicWriteJsonSync(this.manifestIndexFile(digest), index);
  }

  private storeManifest(source: string, digest: string) {
    const target = this.manifestFile(digest);
    if (fs.existsSync(target)) return this.readManifest(digest);
    const directory = this.manifestDir(digest);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.chmodSync(directory, 0o700);
    const temporary = path.join(directory, `${TH_MINI_APP_MANIFEST_FILE}.${process.pid}.${crypto.randomUUID()}.tmp`);
    fs.writeFileSync(temporary, fs.readFileSync(source), { mode: 0o600, flag: "wx" });
    fs.renameSync(temporary, target);
    this.writeManifestIndex(digest, this.now());
    return this.readManifest(digest);
  }

  private storeTree(kind: "frontend", source: string, ref: ThMiniAppFrontendArtifactRef, files: ThMiniAppArtifactFile[]): ThMiniAppStoredArtifact<"frontend">;
  private storeTree(kind: "backend", source: string, ref: ThMiniAppBackendArtifactRef, files: ThMiniAppArtifactFile[]): ThMiniAppStoredArtifact<"backend">;
  private storeTree(kind: ThMiniAppArtifactKind, source: string, ref: ThMiniAppArtifactRef, files: ThMiniAppArtifactFile[]): ThMiniAppStoredArtifact {
    const target = this.packageDir(kind, ref.digest);
    if (fs.existsSync(target)) return this.readArtifact(kind, ref.digest, { verify: true });
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.renameSync(source, target);
    const artifact = this.storedArtifact(target, ref, files, this.now());
    this.writeArtifactIndex(artifact);
    return artifact;
  }

  private storeProject(source: string) {
    const digest = packageDigest(inspectTree(source, this.limits).files);
    const target = path.join(this.rootDir, "projects", digestDirectoryName(digest));
    if (!fs.existsSync(target)) {
      const staging = fs.mkdtempSync(path.join(this.rootDir, "staging", "snapshot-"));
      try {
        copyTree(source, staging, this.limits);
        fs.renameSync(staging, target);
      } finally {
        fs.rmSync(staging, { recursive: true, force: true });
      }
    }
    this.verifyProject(digest);
    return digest;
  }

  verifyProject(digest: string) {
    const source = path.join(this.rootDir, "projects", digestDirectoryName(ThMiniAppDigestSchema.parse(digest)));
    if (!fs.lstatSync(source, { throwIfNoEntry: false })?.isDirectory() || packageDigest(inspectTree(source, this.limits).files) !== digest) {
      throw new ThMiniAppPackageError("invalid_package", "Managed project is missing or modified.");
    }
    return source;
  }

  checkoutProject(digest: string, workspace: string) {
    const source = this.verifyProject(digest);
    const target = fs.mkdtempSync(path.join(workspace, "mini-app-"));
    try {
      copyTree(source, target, this.limits);
      return target;
    } catch (error) {
      fs.rmSync(target, { recursive: true, force: true });
      throw error;
    }
  }

  importProject(projectDir: string): ThMiniAppPreparedRevision {
    this.init();
    const source = assertSourceDirectory(projectDir);
    const staging = path.join(this.rootDir, "staging", `project-${process.pid}-${crypto.randomUUID()}`);
    fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
    try {
      copyTree(source, staging, this.limits);
      const inspectedManifest = readProjectManifest(staging, this.limits);
      const frontendRoot = packageEntry(staging, "frontend", true)!;
      const frontendTree = inspectTree(frontendRoot, this.limits);
      assertFrontendFiles(inspectedManifest.manifest, frontendTree.files);
      const frontendRef = inspectArtifactRef("frontend", frontendTree.files, frontendTree.totalBytes);

      const backendRoot = packageEntry(staging, "backend", Boolean(inspectedManifest.manifest.backend));
      if (!inspectedManifest.manifest.backend && backendRoot) {
        throw new ThMiniAppPackageError("invalid_manifest", "The project contains backend/ but thapp.json does not declare a backend.", "backend");
      }
      const backendTree = backendRoot ? inspectTree(backendRoot, this.limits) : undefined;
      if (inspectedManifest.manifest.backend && backendTree) {
        assertBackendFiles(inspectedManifest.manifest.backend, backendTree.files);
      }
      const backendRef = backendTree
        ? inspectArtifactRef("backend", backendTree.files, backendTree.totalBytes)
        : undefined;

      const projectDigest = this.storeProject(staging);
      const manifest = this.storeManifest(path.join(staging, TH_MINI_APP_MANIFEST_FILE), inspectedManifest.digest);
      const frontend = this.storeTree("frontend", frontendRoot, frontendRef, frontendTree.files);
      const backend = backendRoot && backendRef && backendTree
        ? this.storeTree("backend", backendRoot, backendRef, backendTree.files)
        : undefined;
      return {
        revision: 0,
        projectDigest,
        manifestDigest: manifest.digest,
        manifest: manifest.manifest,
        frontend,
        ...(backend ? { backend } : {}),
        appRevision: ThMiniAppAppRevisionSchema.parse(bindThMiniAppRevision({
          revision: 1,
          manifestDigest: manifest.digest,
          frontend: frontend.ref,
          ...(backend ? { backend: backend.ref } : {}),
        })),
      };
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }

  async ingestArchive(
    stream: Readable,
    input: { digest: string; sizeBytes: number },
  ): Promise<ThMiniAppStoreIngestResult> {
    this.init();
    const expectedDigest = ThMiniAppDigestSchema.parse(input.digest);
    if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes <= 0) {
      throw new ThMiniAppPackageError("invalid_package", "Package archive size must be a positive integer.");
    }
    const expectedSizeBytes = input.sizeBytes;
    if (expectedSizeBytes > TH_MINI_APP_STORE_MAX_ARCHIVE_BYTES) {
      throw new ThMiniAppPackageError(
        "package_too_large",
        `Package archive exceeds ${TH_MINI_APP_STORE_MAX_ARCHIVE_BYTES} bytes.`,
      );
    }
    const archiveDirectory = path.join(this.rootDir, "staging", `ingest-${process.pid}-${crypto.randomUUID()}`);
    const archivePath = path.join(archiveDirectory, "package.tar.gz");
    const projectDirectory = path.join(archiveDirectory, "project");
    fs.mkdirSync(projectDirectory, { recursive: true, mode: 0o700 });
    try {
      const hash = crypto.createHash("sha256");
      let totalBytes = 0;
      const output = fs.openSync(archivePath, "wx", 0o600);
      try {
        for await (const raw of stream) {
          const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
          totalBytes += chunk.length;
          if (totalBytes > TH_MINI_APP_STORE_MAX_ARCHIVE_BYTES) {
            throw new ThMiniAppPackageError(
              "package_too_large",
              `Package archive exceeds ${TH_MINI_APP_STORE_MAX_ARCHIVE_BYTES} bytes.`,
            );
          }
          if (totalBytes > expectedSizeBytes) {
            throw new ThMiniAppPackageError(
              "invalid_package",
              `Package archive exceeds the declared ${expectedSizeBytes} bytes.`,
            );
          }
          hash.update(chunk);
          writeAllSync(output, chunk);
        }
      } finally {
        fs.closeSync(output);
      }
      if (totalBytes !== expectedSizeBytes) {
        throw new ThMiniAppPackageError(
          "invalid_package",
          `Package archive contained ${totalBytes} bytes but declared ${expectedSizeBytes} bytes.`,
        );
      }
      const actualDigest = `sha256:${hash.digest("hex")}`;
      if (actualDigest !== expectedDigest) {
        throw new ThMiniAppPackageError(
          "invalid_package",
          `Package archive digest ${actualDigest} does not match the declared ${expectedDigest}.`,
        );
      }
      assertGzipArchive(archivePath);
      const entries = await inspectStoreArchive(archivePath, this.limits);
      await extractStoreArchive(archivePath, projectDirectory, entries, this.limits);

      const inspectedManifest = readProjectManifest(projectDirectory, this.limits);
      if (!inspectedManifest.manifest.miniAppId || !inspectedManifest.manifest.version) {
        throw new ThMiniAppPackageError(
          "invalid_manifest",
          "Store packages must declare miniAppId and a canonical SemVer version in thapp.json.",
          TH_MINI_APP_MANIFEST_FILE,
        );
      }
      const frontendRoot = packageEntry(projectDirectory, "frontend", true)!;
      const frontendTree = inspectTree(frontendRoot, this.limits);
      assertFrontendFiles(inspectedManifest.manifest, frontendTree.files);
      const frontendRef = inspectArtifactRef("frontend", frontendTree.files, frontendTree.totalBytes);

      const backendRoot = packageEntry(projectDirectory, "backend", Boolean(inspectedManifest.manifest.backend));
      if (!inspectedManifest.manifest.backend && backendRoot) {
        throw new ThMiniAppPackageError("invalid_manifest", "The package contains backend/ but thapp.json does not declare a backend.", "backend");
      }
      const backendTree = backendRoot ? inspectTree(backendRoot, this.limits) : undefined;
      if (inspectedManifest.manifest.backend && backendTree) {
        assertBackendFiles(inspectedManifest.manifest.backend, backendTree.files);
      }
      const backendRef = backendTree
        ? inspectArtifactRef("backend", backendTree.files, backendTree.totalBytes)
        : undefined;

      const projectDigest = this.storeProject(projectDirectory);
      const manifest = this.storeManifest(path.join(projectDirectory, TH_MINI_APP_MANIFEST_FILE), inspectedManifest.digest);
      const frontend = this.storeTree("frontend", frontendRoot, frontendRef, frontendTree.files);
      const backend = backendRoot && backendRef && backendTree
        ? this.storeTree("backend", backendRoot, backendRef, backendTree.files)
        : undefined;
      return ThMiniAppStoreIngestResultSchema.parse({
        projectDigest,
        manifest: manifest.manifest,
        manifestDigest: manifest.digest,
        frontend: frontend.ref,
        ...(backend ? { backend: backend.ref } : {}),
      });
    } finally {
      fs.rmSync(archiveDirectory, { recursive: true, force: true });
    }
  }

  prepareRevision(input: { revision: number; projectDir: string }): ThMiniAppPreparedRevision {
    const imported = this.importProject(input.projectDir);
    const appRevision = ThMiniAppAppRevisionSchema.parse(bindThMiniAppRevision({
      revision: input.revision,
      manifestDigest: imported.manifestDigest,
      frontend: imported.frontend.ref,
      ...(imported.backend ? { backend: imported.backend.ref } : {}),
    }));
    return { ...imported, revision: input.revision, appRevision };
  }

  readManifest(digestInput: string): ThMiniAppStoredManifest {
    this.init();
    const digest = ThMiniAppDigestSchema.parse(digestInput);
    const file = this.manifestFile(digest);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) {
      throw new ThMiniAppPackageError("invalid_manifest", "Stored th-mini-app manifest does not exist.", TH_MINI_APP_MANIFEST_FILE);
    }
    const bytes = fs.readFileSync(file);
    if (digestOfBytes(bytes) !== digest) {
      throw new ThMiniAppPackageError("invalid_package", "Stored th-mini-app manifest no longer matches its digest.", TH_MINI_APP_MANIFEST_FILE);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(bytes.toString("utf8"));
    } catch (error) {
      throw new ThMiniAppPackageError("invalid_manifest", error instanceof Error ? error.message : String(error), TH_MINI_APP_MANIFEST_FILE);
    }
    const manifest = parseThMiniAppManifest(raw);
    let storedAt = "";
    try {
      const index = JSON.parse(fs.readFileSync(this.manifestIndexFile(digest), "utf8")) as Partial<StoredManifestIndex>;
      if (index.digest === digest) storedAt = String(index.storedAt || "");
    } catch {
      storedAt = "";
    }
    return { digest, manifest, storedAt: storedAt || stat.mtime.toISOString() };
  }

  readArtifact(kindInput: "frontend", digestInput: string, options?: { verify?: boolean }): ThMiniAppStoredArtifact<"frontend">;
  readArtifact(kindInput: "backend", digestInput: string, options?: { verify?: boolean }): ThMiniAppStoredArtifact<"backend">;
  readArtifact(kindInput: ThMiniAppArtifactKind, digestInput: string, options?: { verify?: boolean }): ThMiniAppStoredArtifact;
  readArtifact(kindInput: ThMiniAppArtifactKind, digestInput: string, options: { verify?: boolean } = {}): ThMiniAppStoredArtifact {
    this.init();
    const kind = kindInput === "frontend" || kindInput === "backend"
      ? kindInput
      : (() => { throw new ThMiniAppPackageError("wrong_package_kind", "Artifact kind must be frontend or backend."); })();
    const digest = ThMiniAppDigestSchema.parse(digestInput);
    const root = this.packageDir(kind, digest);
    const indexFile = this.artifactIndexFile(kind, digest);
    if (!fs.existsSync(root)) throw new ThMiniAppPackageError("invalid_package", `Package ${digest} does not exist.`, digest);
    let artifact: ThMiniAppStoredArtifact | undefined;
    if (fs.existsSync(indexFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(indexFile, "utf8")) as Partial<StoredArtifactIndex>;
        if (raw.schemaVersion !== ARTIFACT_INDEX_SCHEMA_VERSION) throw new Error("Unsupported package index version.");
        const ref = kind === "frontend" ? ThMiniAppFrontendArtifactRefSchema.parse(raw.artifact) : ThMiniAppBackendArtifactRefSchema.parse(raw.artifact);
        const files = (raw.files || []).map((file) => ThMiniAppArtifactFileSchema.parse(file));
        artifact = this.storedArtifact(root, ref, files, String(raw.storedAt || ""));
      } catch (error) {
        throw new ThMiniAppPackageError("invalid_package", `Stored package metadata is invalid: ${error instanceof Error ? error.message : String(error)}`, digest);
      }
    } else {
      const inspected = inspectTree(root, this.limits);
      const ref = kind === "frontend"
        ? inspectArtifactRef("frontend", inspected.files, inspected.totalBytes)
        : inspectArtifactRef("backend", inspected.files, inspected.totalBytes);
      if (ref.digest !== digest) throw new ThMiniAppPackageError("invalid_package", "Stored package contents do not match their digest.", digest);
      artifact = this.storedArtifact(root, ref, inspected.files, this.now());
      this.writeArtifactIndex(artifact);
    }
    if (artifact.ref.digest !== digest || artifact.ref.kind !== kind) {
      throw new ThMiniAppPackageError("wrong_package_kind", `Stored artifact ${digest} has different metadata.`, digest);
    }
    if (options.verify) {
      const inspected = inspectTree(root, this.limits);
      const ref = kind === "frontend"
        ? inspectArtifactRef("frontend", inspected.files, inspected.totalBytes)
        : inspectArtifactRef("backend", inspected.files, inspected.totalBytes);
      if (ref.digest !== artifact.ref.digest || ref.sizeBytes !== artifact.ref.sizeBytes || ref.fileCount !== artifact.ref.fileCount) {
        throw new ThMiniAppPackageError("invalid_package", "Stored package contents do not match their recorded artifact.", digest);
      }
      artifact = this.storedArtifact(root, ref, inspected.files, artifact.storedAt);
    }
    return artifact;
  }

  readFrontendDelivery(manifestDigestInput: string, frontendDigestInput: string): ThMiniAppFrontendDelivery {
    const manifest = this.readManifest(manifestDigestInput).manifest;
    const artifact = this.readArtifact("frontend", frontendDigestInput, { verify: true });
    assertFrontendFiles(manifest, artifact.files);
    return ThMiniAppFrontendDeliverySchema.parse({
      ref: artifact.ref,
      entry: manifest.frontend.entry,
      files: artifact.files.map((file) => ({ ...file })),
    });
  }

  readFrontendFile(manifestDigest: string, frontendDigest: string, relativePath: string): ThMiniAppFrontendFile {
    const normalized = safeRelativePath(relativePath.split("/").join(path.sep), this.limits);
    const delivery = this.readFrontendDelivery(manifestDigest, frontendDigest);
    const artifact = this.readArtifact("frontend", frontendDigest, { verify: true });
    const file = artifact.files.find((entry) => entry.path === normalized);
    if (!file) throw new ThMiniAppPackageError("missing_entry", `Frontend file ${normalized} does not exist.`, normalized);
    const absolute = path.join(artifact.root, ...normalized.split("/"));
    if (!isInside(artifact.root, absolute)) throw new ThMiniAppPackageError("unsafe_path", "Frontend file escapes its artifact root.", normalized);
    const stat = fs.lstatSync(absolute);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) {
      throw new ThMiniAppPackageError("non_regular_file", "Frontend delivery only serves regular files.", normalized);
    }
    const bytes = fs.readFileSync(absolute);
    if (bytes.length !== file.sizeBytes || digestOfBytes(bytes) !== file.digest) {
      throw new ThMiniAppPackageError("invalid_package", "Frontend file changed after artifact verification.", normalized);
    }
    return {
      path: normalized,
      contentType: contentTypeForPath(normalized),
      bytes,
      artifact: delivery.ref as ThMiniAppFrontendArtifactRef,
    };
  }

  /** Removes unreferenced content-addressed packages after a safety grace period. */
  collectGarbage(input: ThMiniAppPackageGcInput): ThMiniAppPackageGcResult {
    const parsed = ThMiniAppPackageGcInputSchema.parse(input);
    this.init();
    if (parsed.deletedAppIds.length) {
      const data = path.join(this.rootDir, "data");
      const apps = path.join(data, "apps");
      const storage = path.join(this.rootDir, "storage");
      for (const directory of [data, apps, storage]) {
        const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
        if (stat && !stat.isDirectory()) throw new ThMiniAppPackageError("unsafe_path", "Invalid app data directory.");
      }
      for (const appId of parsed.deletedAppIds) {
        const name = digestOfBytes(appId).slice(7);
        fs.rmSync(path.join(apps, name), { recursive: true, force: true });
        fs.rmSync(path.join(storage, `${name}.json`), { force: true });
      }
    }
    const nowMs = Date.parse(this.now());
    const collect = (directoryName: "frontend" | "backend" | "manifests" | "projects", liveDigests: readonly string[]) => {
      const live = new Set(liveDigests);
      const removed: string[] = [];
      let skippedRecent = 0;
      const directory = path.join(this.rootDir, directoryName);
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue;
        const digest = `sha256:${entry.name}`;
        if (live.has(digest)) continue;
        const target = path.join(directory, entry.name);
        const indexFile = directoryName === "projects" ? path.join(this.rootDir, "index", `project-${entry.name}.json`) : directoryName === "manifests"
          ? this.manifestIndexFile(digest)
          : this.artifactIndexFile(directoryName, digest);
        let storedAtMs = Number.NaN;
        try {
          const raw = JSON.parse(fs.readFileSync(indexFile, "utf8")) as { storedAt?: unknown };
          if (typeof raw.storedAt === "string") storedAtMs = Date.parse(raw.storedAt);
        } catch {
          // Missing or malformed indexes fall back to the directory mtime.
        }
        if (!Number.isFinite(storedAtMs)) storedAtMs = fs.statSync(target).mtimeMs;
        if (nowMs - storedAtMs < parsed.minimumAgeMs) {
          skippedRecent += 1;
          continue;
        }
        fs.rmSync(target, { recursive: true, force: true });
        fs.rmSync(indexFile, { force: true });
        removed.push(digest);
      }
      return { removed: removed.sort(), skippedRecent };
    };
    const manifests = collect("manifests", parsed.liveManifestDigests);
    const projects = collect("projects", parsed.liveProjectDigests);
    const frontend = collect("frontend", parsed.liveFrontendDigests);
    const backend = collect("backend", parsed.liveBackendDigests);
    return ThMiniAppPackageGcResultSchema.parse({
      removedManifestDigests: manifests.removed,
      removedFrontendDigests: frontend.removed,
      removedBackendDigests: backend.removed,
      skippedRecent: projects.skippedRecent + manifests.skippedRecent + frontend.skippedRecent + backend.skippedRecent,
    });
  }
}

export type { ThMiniAppBackendConfig };

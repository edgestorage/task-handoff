import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { atomicWriteJsonSync } from "@task-handoff/core/storage/atomic-write";
import {
  MINI_APP_PACKAGE_MANIFEST_FILE,
  MiniAppArtifactDigestSchema,
  MiniAppArtifactKindSchema,
  MiniAppArtifactRefSchema,
  MiniAppFrontendArtifactRefSchema,
  MiniAppInstanceArtifactRefSchema,
  MiniAppPackageGcInputSchema,
  MiniAppPackageGcResultSchema,
  assertMiniAppScriptContracts,
  bindMiniAppRevision,
  canonicalMiniAppJson,
  parseMiniAppFrontendManifest,
  parseMiniAppInstanceManifest,
  type MiniAppAppRevision,
  type MiniAppArtifactKind,
  type MiniAppArtifactRef,
  type MiniAppFrontendManifest,
  type MiniAppInstanceManifest,
  type MiniAppPackageGcInput,
  type MiniAppPackageGcResult,
  type MiniAppPackageErrorCode,
} from "@task-handoff/protocol/mini-app-internal";

const ARTIFACT_INDEX_SCHEMA_VERSION = 1;

export const DEFAULT_MINI_APP_PACKAGE_LIMITS = {
  maxFiles: 10_000,
  maxFileBytes: 64 * 1024 * 1024,
  maxTotalBytes: 512 * 1024 * 1024,
  maxPathLength: 1_024,
} as const;

export type MiniAppPackageLimits = typeof DEFAULT_MINI_APP_PACKAGE_LIMITS;

export type MiniAppArtifactFile = {
  path: string;
  sizeBytes: number;
  digest: string;
};

export type MiniAppStoredArtifact = {
  ref: MiniAppArtifactRef;
  manifest: MiniAppFrontendManifest | MiniAppInstanceManifest;
  files: MiniAppArtifactFile[];
  storedAt: string;
  /** Absolute private directory. Never expose this through a public API. */
  root: string;
};

export type MiniAppPreparedRevision = {
  revision: number;
  frontend: MiniAppStoredArtifact;
  instance?: MiniAppStoredArtifact;
  appRevision: MiniAppAppRevision;
};

export type MiniAppFrontendDelivery = {
  ref: MiniAppArtifactRef;
  entry: string;
  files: MiniAppArtifactFile[];
};

export type MiniAppFrontendFile = {
  path: string;
  contentType: string;
  bytes: Buffer;
  artifact: MiniAppArtifactRef;
};

type StoredArtifactIndex = {
  schemaVersion: 1;
  artifact: MiniAppArtifactRef;
  manifest: unknown;
  files: MiniAppArtifactFile[];
  storedAt: string;
};

export class MiniAppPackageError extends Error {
  readonly code: MiniAppPackageErrorCode;
  readonly path?: string;
  readonly statusCode = 400;

  constructor(code: MiniAppPackageErrorCode, message: string, artifactPath?: string) {
    super(message);
    this.name = "MiniAppPackageError";
    this.code = code;
    if (artifactPath !== undefined) this.path = artifactPath;
  }
}

function digestOfBytes(value: Buffer) {
  return `sha256:${crypto.createHash("sha256").update(value).digest("hex")}`;
}

function packageDigest(files: readonly MiniAppArtifactFile[]) {
  const hash = crypto.createHash("sha256");
  hash.update("task-handoff:mini-app-package:v1\0");
  for (const file of files) {
    hash.update(`${file.path}\0${file.sizeBytes}\0${file.digest}\n`);
  }
  return `sha256:${hash.digest("hex")}`;
}

function artifactDirectoryName(digest: string) {
  return digest.slice("sha256:".length);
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

function safeRelativePath(relative: string, limits: MiniAppPackageLimits) {
  const value = relative.split(path.sep).join("/");
  if (!value || value.length > limits.maxPathLength || value.includes("\0") || value.includes("\\")) {
    throw new MiniAppPackageError("unsafe_path", "Package path is empty, too long, or uses unsupported separators.", value);
  }
  if (value.startsWith("/") || /^[a-zA-Z]:/.test(value)) {
    throw new MiniAppPackageError("unsafe_path", "Package path must be relative to the package root.", value);
  }
  if (value.split("/").some((segment) => !segment || segment === "." || segment === "..")) {
    throw new MiniAppPackageError("unsafe_path", "Package path contains an empty, current, or parent segment.", value);
  }
  return value;
}

function assertSourceDirectory(sourceDir: string) {
  const resolved = path.resolve(sourceDir);
  const stat = fs.lstatSync(resolved, { throwIfNoEntry: false });
  if (!stat) throw new MiniAppPackageError("invalid_package", "Package source must be a directory.");
  if (!stat.isDirectory()) throw new MiniAppPackageError("invalid_package", "Package source must be a directory.");
  if (stat.isSymbolicLink()) throw new MiniAppPackageError("symlink", "Package source must not be a symbolic link.");
  return fs.realpathSync(resolved);
}

function sortedDirectoryEntries(directory: string) {
  return fs.readdirSync(directory, { withFileTypes: true }).sort((left, right) => Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)));
}

function copyTree(root: string, target: string, limits: MiniAppPackageLimits) {
  let fileCount = 0;
  let totalBytes = 0;

  const copyDirectory = (sourceDirectory: string, targetDirectory: string) => {
    for (const entry of sortedDirectoryEntries(sourceDirectory)) {
      const source = path.join(sourceDirectory, entry.name);
      const relative = safeRelativePath(path.relative(root, source), limits);
      const destination = path.join(targetDirectory, entry.name);
      if (!isInside(target, destination)) {
        throw new MiniAppPackageError("unsafe_path", "Package entry escapes its staging root.", relative);
      }
      const stat = fs.lstatSync(source);
      if (stat.isSymbolicLink()) {
        throw new MiniAppPackageError("symlink", "Packages must not contain symbolic links.", relative);
      }
      if (stat.isDirectory()) {
        fs.mkdirSync(destination, { recursive: true, mode: 0o700 });
        fs.chmodSync(destination, 0o700);
        copyDirectory(source, destination);
        continue;
      }
      if (!stat.isFile() || stat.nlink > 1) {
        throw new MiniAppPackageError("non_regular_file", "Packages may contain only regular files and directories without hard links.", relative);
      }
      fileCount += 1;
      if (fileCount > limits.maxFiles) {
        throw new MiniAppPackageError("too_many_files", `Package contains more than ${limits.maxFiles} files.`);
      }
      if (stat.size > limits.maxFileBytes) {
        throw new MiniAppPackageError("file_too_large", `Package file exceeds ${limits.maxFileBytes} bytes.`, relative);
      }
      totalBytes += stat.size;
      if (totalBytes > limits.maxTotalBytes) {
        throw new MiniAppPackageError("package_too_large", `Package exceeds ${limits.maxTotalBytes} bytes.`, relative);
      }
      fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(destination, 0o600);
    }
  };

  copyDirectory(root, target);
}

function inspectTree(root: string, limits: MiniAppPackageLimits) {
  const files: MiniAppArtifactFile[] = [];
  let totalBytes = 0;

  const visit = (directory: string) => {
    for (const entry of sortedDirectoryEntries(directory)) {
      const absolute = path.join(directory, entry.name);
      const relative = safeRelativePath(path.relative(root, absolute), limits);
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) {
        throw new MiniAppPackageError("symlink", "Packages must not contain symbolic links.", relative);
      }
      if (stat.isDirectory()) {
        visit(absolute);
        continue;
      }
      if (!stat.isFile() || stat.nlink > 1) {
        throw new MiniAppPackageError("non_regular_file", "Packages may contain only regular files and directories without hard links.", relative);
      }
      if (files.length >= limits.maxFiles) {
        throw new MiniAppPackageError("too_many_files", `Package contains more than ${limits.maxFiles} files.`);
      }
      if (stat.size > limits.maxFileBytes) {
        throw new MiniAppPackageError("file_too_large", `Package file exceeds ${limits.maxFileBytes} bytes.`, relative);
      }
      totalBytes += stat.size;
      if (totalBytes > limits.maxTotalBytes) {
        throw new MiniAppPackageError("package_too_large", `Package exceeds ${limits.maxTotalBytes} bytes.`, relative);
      }
      files.push({ path: relative, sizeBytes: stat.size, digest: digestOfBytes(fs.readFileSync(absolute)) });
    }
  };

  visit(root);
  files.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
  return { files, totalBytes, digest: packageDigest(files) };
}

function readPackageManifest(kind: MiniAppArtifactKind, root: string) {
  const manifestPath = path.join(root, MINI_APP_PACKAGE_MANIFEST_FILE);
  const stat = fs.lstatSync(manifestPath, { throwIfNoEntry: false });
  if (!stat || !stat.isFile() || stat.isSymbolicLink()) {
    throw new MiniAppPackageError("invalid_manifest", `Package must contain a regular ${MINI_APP_PACKAGE_MANIFEST_FILE}.`, MINI_APP_PACKAGE_MANIFEST_FILE);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch {
    throw new MiniAppPackageError("invalid_manifest", `${MINI_APP_PACKAGE_MANIFEST_FILE} is not valid JSON.`, MINI_APP_PACKAGE_MANIFEST_FILE);
  }
  const envelope = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  if (envelope.kind !== kind) {
    throw new MiniAppPackageError("wrong_package_kind", `Expected a ${kind} package, received ${String(envelope.kind)}.`, MINI_APP_PACKAGE_MANIFEST_FILE);
  }
  try {
    if (kind === "frontend") return parseMiniAppFrontendManifest(parsed);
    return parseMiniAppInstanceManifest(parsed);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new MiniAppPackageError("invalid_manifest", message, MINI_APP_PACKAGE_MANIFEST_FILE);
  }
}

function requirePackageEntry(files: readonly MiniAppArtifactFile[], entry: string, kind: MiniAppArtifactKind, label: string) {
  if (!files.some((file) => file.path === entry)) {
    throw new MiniAppPackageError("missing_entry", `${label} entry ${entry} is missing from the ${kind} package.`, entry);
  }
}

function inspectPackage(kind: MiniAppArtifactKind, root: string, limits: MiniAppPackageLimits) {
  const manifest = readPackageManifest(kind, root);
  if (manifest.kind !== kind) {
    throw new MiniAppPackageError("wrong_package_kind", `Expected a ${kind} package, received ${manifest.kind}.`, MINI_APP_PACKAGE_MANIFEST_FILE);
  }
  const tree = inspectTree(root, limits);
  if (kind === "frontend") {
    const frontend = manifest as MiniAppFrontendManifest;
    requirePackageEntry(tree.files, frontend.entry, kind, "Frontend");
    if (!/\.(?:html?|xhtml)$/i.test(frontend.entry)) {
      throw new MiniAppPackageError("invalid_manifest", "Frontend entry must be an HTML document.", frontend.entry);
    }
  } else {
    const instance = manifest as MiniAppInstanceManifest;
    for (const script of instance.scripts) requirePackageEntry(tree.files, script.entry, kind, `Script ${script.id}`);
  }
  return {
    manifest,
    files: tree.files,
    sizeBytes: tree.totalBytes,
    digest: tree.digest,
    manifestDigest: digestOfBytes(Buffer.from(canonicalMiniAppJson(manifest), "utf8")),
  };
}

export class MiniAppPackageStore {
  private readonly rootDir: string;
  private readonly limits: MiniAppPackageLimits;
  private readonly now: () => string;
  private initialized = false;

  constructor(rootDir: string, options: { limits?: Partial<MiniAppPackageLimits>; now?: () => string } = {}) {
    this.rootDir = path.resolve(rootDir);
    this.limits = { ...DEFAULT_MINI_APP_PACKAGE_LIMITS, ...options.limits };
    this.now = options.now || (() => new Date().toISOString());
  }

  init() {
    if (this.initialized) return;
    for (const directory of [
      this.rootDir,
      path.join(this.rootDir, "frontend"),
      path.join(this.rootDir, "instance"),
      path.join(this.rootDir, "index", "frontend"),
      path.join(this.rootDir, "index", "instance"),
      path.join(this.rootDir, "staging"),
    ]) {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      fs.chmodSync(directory, 0o700);
    }
    for (const entry of fs.readdirSync(path.join(this.rootDir, "staging"), { withFileTypes: true })) {
      fs.rmSync(path.join(this.rootDir, "staging", entry.name), { recursive: true, force: true });
    }
    this.initialized = true;
  }

  private packageDir(kind: MiniAppArtifactKind, digest: string) {
    return path.join(this.rootDir, kind, artifactDirectoryName(digest));
  }

  private indexFile(kind: MiniAppArtifactKind, digest: string) {
    return path.join(this.rootDir, "index", kind, `${artifactDirectoryName(digest)}.json`);
  }

  private storedArtifact(root: string, ref: MiniAppArtifactRef, manifest: MiniAppFrontendManifest | MiniAppInstanceManifest, files: MiniAppArtifactFile[], storedAt: string): MiniAppStoredArtifact {
    return { ref, manifest, files, storedAt, root };
  }

  private writeIndex(artifact: MiniAppStoredArtifact) {
    const index: StoredArtifactIndex = {
      schemaVersion: ARTIFACT_INDEX_SCHEMA_VERSION,
      artifact: artifact.ref,
      manifest: artifact.manifest,
      files: artifact.files,
      storedAt: artifact.storedAt,
    };
    atomicWriteJsonSync(this.indexFile(artifact.ref.kind, artifact.ref.digest), index);
    fs.chmodSync(this.indexFile(artifact.ref.kind, artifact.ref.digest), 0o600);
  }

  importDirectory(kindInput: MiniAppArtifactKind, sourceDir: string): MiniAppStoredArtifact {
    const kind = MiniAppArtifactKindSchema.parse(kindInput);
    this.init();
    const source = assertSourceDirectory(sourceDir);
    const staging = path.join(this.rootDir, "staging", `import-${crypto.randomUUID()}`);
    fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
    try {
      copyTree(source, staging, this.limits);
      const inspected = inspectPackage(kind, staging, this.limits);
      const ref = MiniAppArtifactRefSchema.parse({
        kind,
        digest: inspected.digest,
        manifestDigest: inspected.manifestDigest,
        sizeBytes: inspected.sizeBytes,
        fileCount: inspected.files.length,
      });
      const destination = this.packageDir(kind, ref.digest);
      if (fs.existsSync(destination)) {
        fs.rmSync(staging, { recursive: true, force: true });
        return this.verifyArtifact(kind, ref.digest);
      }
      fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
      fs.renameSync(staging, destination);
      const artifact = this.storedArtifact(destination, ref, inspected.manifest, inspected.files, this.now());
      this.writeIndex(artifact);
      return artifact;
    } catch (error) {
      fs.rmSync(staging, { recursive: true, force: true });
      if (error instanceof MiniAppPackageError) throw error;
      throw new MiniAppPackageError("invalid_package", error instanceof Error ? error.message : String(error));
    }
  }

  readArtifact(kindInput: MiniAppArtifactKind, digestInput: string, options: { verify?: boolean } = {}): MiniAppStoredArtifact {
    const kind = MiniAppArtifactKindSchema.parse(kindInput);
    const digest = MiniAppArtifactDigestSchema.parse(digestInput);
    const root = this.packageDir(kind, digest);
    if (!fs.existsSync(root)) {
      throw new MiniAppPackageError("invalid_package", `Package ${digest} does not exist.`, digest);
    }
    const indexFile = this.indexFile(kind, digest);
    let artifact: MiniAppStoredArtifact | undefined;
    if (fs.existsSync(indexFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(indexFile, "utf8")) as Partial<StoredArtifactIndex>;
        if (raw.schemaVersion !== ARTIFACT_INDEX_SCHEMA_VERSION) throw new Error("Unsupported artifact index version.");
        const ref = MiniAppArtifactRefSchema.parse(raw.artifact);
        if (ref.kind !== kind || ref.digest !== digest) throw new Error("Artifact index does not match its path.");
        const manifest = kind === "frontend"
          ? parseMiniAppFrontendManifest(raw.manifest)
          : parseMiniAppInstanceManifest(raw.manifest);
        const files = Array.isArray(raw.files) ? raw.files.map((file) => {
          if (!file || typeof file !== "object") throw new Error("Invalid artifact file entry.");
          return {
            path: String((file as MiniAppArtifactFile).path),
            sizeBytes: Number((file as MiniAppArtifactFile).sizeBytes),
            digest: String((file as MiniAppArtifactFile).digest),
          };
        }) : [];
        artifact = this.storedArtifact(root, ref, manifest, files, String(raw.storedAt || ""));
      } catch (error) {
        throw new MiniAppPackageError("invalid_package", `Stored package metadata is invalid: ${error instanceof Error ? error.message : String(error)}`, digest);
      }
    }
    if (!artifact) {
      const inspected = inspectPackage(kind, root, this.limits);
      const ref = MiniAppArtifactRefSchema.parse({
        kind,
        digest: inspected.digest,
        manifestDigest: inspected.manifestDigest,
        sizeBytes: inspected.sizeBytes,
        fileCount: inspected.files.length,
      });
      if (ref.digest !== digest) {
        throw new MiniAppPackageError("invalid_package", "Stored package contents do not match their digest.", digest);
      }
      artifact = this.storedArtifact(root, ref, inspected.manifest, inspected.files, this.now());
      this.writeIndex(artifact);
    }
    if (options.verify) {
      const inspected = inspectPackage(kind, root, this.limits);
      if (
        inspected.digest !== artifact.ref.digest
        || inspected.manifestDigest !== artifact.ref.manifestDigest
        || inspected.sizeBytes !== artifact.ref.sizeBytes
        || inspected.files.length !== artifact.ref.fileCount
      ) {
        throw new MiniAppPackageError("invalid_package", "Stored package contents do not match their recorded artifact.", digest);
      }
      artifact = this.storedArtifact(root, artifact.ref, inspected.manifest, inspected.files, artifact.storedAt);
    }
    return artifact;
  }

  verifyArtifact(kind: MiniAppArtifactKind, digest: string) {
    return this.readArtifact(kind, digest, { verify: true });
  }

  readFrontendManifest(digest: string): MiniAppFrontendManifest {
    const artifact = this.verifyArtifact("frontend", digest);
    if (artifact.manifest.kind !== "frontend") {
      throw new MiniAppPackageError("wrong_package_kind", "Artifact is not a frontend package.", digest);
    }
    return artifact.manifest;
  }

  readInstanceManifest(digest: string): MiniAppInstanceManifest {
    const artifact = this.verifyArtifact("instance", digest);
    if (artifact.manifest.kind !== "instance") {
      throw new MiniAppPackageError("wrong_package_kind", "Artifact is not an instance package.", digest);
    }
    return artifact.manifest;
  }

  readInstanceScript(digest: string, scriptId: string): {
    artifact: MiniAppStoredArtifact;
    script: MiniAppInstanceManifest["scripts"][number];
    entryPath: string;
  } {
    const artifact = this.verifyArtifact("instance", digest);
    if (artifact.manifest.kind !== "instance") {
      throw new MiniAppPackageError("wrong_package_kind", "Artifact is not an instance package.", digest);
    }
    const script = artifact.manifest.scripts.find((candidate) => candidate.id === scriptId);
    if (!script) {
      throw new MiniAppPackageError("missing_entry", `Instance package does not declare script ${scriptId}.`, scriptId);
    }
    const entryPath = path.join(artifact.root, ...script.entry.split("/"));
    if (!isInside(artifact.root, entryPath) || !artifact.files.some((file) => file.path === script.entry)) {
      throw new MiniAppPackageError("missing_entry", `Instance script ${scriptId} entry is missing.`, script.entry);
    }
    return { artifact, script, entryPath };
  }

  readFrontendDelivery(digest: string): MiniAppFrontendDelivery {
    const artifact = this.verifyArtifact("frontend", digest);
    const manifest = artifact.manifest as MiniAppFrontendManifest;
    return { ref: artifact.ref, entry: manifest.entry, files: artifact.files.map((file) => ({ ...file })) };
  }

  readFrontendFile(digest: string, relativePath: string): MiniAppFrontendFile {
    const normalized = safeRelativePath(relativePath.split("/").join(path.sep), this.limits);
    const artifact = this.verifyArtifact("frontend", digest);
    const file = artifact.files.find((entry) => entry.path === normalized);
    if (!file) {
      throw new MiniAppPackageError("missing_entry", `Frontend file ${normalized} does not exist.`, normalized);
    }
    const absolute = path.join(artifact.root, ...normalized.split("/"));
    if (!isInside(artifact.root, absolute)) {
      throw new MiniAppPackageError("unsafe_path", "Frontend file escapes its artifact root.", normalized);
    }
    const stat = fs.lstatSync(absolute);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) {
      throw new MiniAppPackageError("non_regular_file", "Frontend delivery only serves regular files.", normalized);
    }
    const bytes = fs.readFileSync(absolute);
    if (bytes.length !== file.sizeBytes || digestOfBytes(bytes) !== file.digest) {
      throw new MiniAppPackageError("invalid_package", "Frontend file changed after artifact verification.", normalized);
    }
    return { path: normalized, contentType: contentTypeForPath(normalized), bytes, artifact: artifact.ref };
  }

  /** Removes unreferenced content-addressed packages after a safety grace
   * period. Staging directories and live node-agent references are untouched. */
  collectGarbage(input: MiniAppPackageGcInput): MiniAppPackageGcResult {
    const parsed = MiniAppPackageGcInputSchema.parse(input);
    this.init();
    const nowMs = Date.parse(this.now());
    const collect = (kind: MiniAppArtifactKind, liveDigests: readonly string[]) => {
      const live = new Set(liveDigests);
      const root = path.join(this.rootDir, kind);
      const removed: string[] = [];
      let skippedRecent = 0;
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue;
        const digest = `sha256:${entry.name}`;
        if (live.has(digest)) continue;
        const directory = path.join(root, entry.name);
        const index = this.indexFile(kind, digest);
        let storedAtMs = Number.NaN;
        try {
          const indexValue = JSON.parse(fs.readFileSync(index, "utf8")) as { storedAt?: unknown };
          if (typeof indexValue.storedAt === "string") storedAtMs = Date.parse(indexValue.storedAt);
        } catch {
          // Missing or malformed indexes fall back to the directory mtime.
        }
        if (!Number.isFinite(storedAtMs)) storedAtMs = fs.statSync(directory).mtimeMs;
        if (nowMs - storedAtMs < parsed.minimumAgeMs) {
          skippedRecent += 1;
          continue;
        }
        fs.rmSync(directory, { recursive: true, force: true });
        fs.rmSync(index, { force: true });
        removed.push(digest);
      }
      return { removed: removed.sort(), skippedRecent };
    };
    const frontend = collect("frontend", parsed.liveFrontendDigests);
    const instance = collect("instance", parsed.liveInstanceDigests);
    return MiniAppPackageGcResultSchema.parse({
      removedFrontendDigests: frontend.removed,
      removedInstanceDigests: instance.removed,
      skippedRecent: frontend.skippedRecent + instance.skippedRecent,
    });
  }

  /** Store both artifacts and validate the cross-package script contract. The
   * caller still owns the authoritative revision transaction in node-agent. */
  prepareRevision(input: {
    revision: number;
    frontendDir?: string;
    frontendDigest?: string;
    instanceDir?: string;
    /** undefined retains the current instance package by digest; null removes it. */
    instanceDigest?: string | null;
  }): MiniAppPreparedRevision {
    const frontend = input.frontendDir
      ? this.importDirectory("frontend", input.frontendDir)
      : input.frontendDigest
        ? this.readArtifact("frontend", input.frontendDigest, { verify: true })
        : undefined;
    if (!frontend) throw new MiniAppPackageError("invalid_package", "A frontend package directory or digest is required.", "frontend");
    const instance = input.instanceDir
      ? this.importDirectory("instance", input.instanceDir)
      : input.instanceDigest
        ? this.readArtifact("instance", input.instanceDigest, { verify: true })
        : input.instanceDigest === null
          ? undefined
          : undefined;
    try {
      assertMiniAppScriptContracts(frontend.manifest as MiniAppFrontendManifest, instance?.manifest as MiniAppInstanceManifest | undefined);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new MiniAppPackageError("contract_mismatch", detail, MINI_APP_PACKAGE_MANIFEST_FILE);
    }
    const appRevision = bindMiniAppRevision({
      revision: input.revision,
      frontend: MiniAppFrontendArtifactRefSchema.parse(frontend.ref),
      ...(instance ? { instance: MiniAppInstanceArtifactRefSchema.parse(instance.ref) } : {}),
    });
    return { revision: input.revision, frontend, ...(instance ? { instance } : {}), appRevision };
  }
}

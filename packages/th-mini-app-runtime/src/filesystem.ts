import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ThMiniAppProtocolError,
  ThMiniAppReadFileInputSchema,
  ThMiniAppStatResultSchema,
  ThMiniAppWriteFileInputSchema,
  type ThMiniAppDirectoryEntry,
  type ThMiniAppReadFileInput,
  type ThMiniAppReadFileResult,
  type ThMiniAppStatResult,
  type ThMiniAppWriteFileInput,
} from "@task-handoff/th-mini-app-protocol";

export type ThMiniAppFileViewLimits = {
  maxReadBytes: number;
  maxWriteBytes: number;
  maxDirectoryEntries: number;
};

export const DEFAULT_TH_MINI_APP_FILE_VIEW_LIMITS: ThMiniAppFileViewLimits = Object.freeze({
  maxReadBytes: 8 * 1024 * 1024,
  maxWriteBytes: 4 * 1024 * 1024,
  maxDirectoryEntries: 2_000,
});

function inside(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function normalizedVirtualPath(input: string, virtualRoot: string) {
  if (input.includes("\\") || input.includes("\0")) {
    throw new ThMiniAppProtocolError("capability_denied", "The requested path is not a valid virtual path.");
  }
  const normalized = path.posix.normalize(input);
  if (normalized !== input || (normalized !== virtualRoot && !normalized.startsWith(`${virtualRoot}/`))) {
    throw new ThMiniAppProtocolError("capability_denied", "The requested path escapes its capability root.", { path: virtualRoot });
  }
  return normalized;
}

function publicVirtualPath(virtualRoot: string, physical: string, root: string) {
  const relative = path.relative(root, physical).split(path.sep).join("/");
  return relative ? `${virtualRoot}/${relative}` : virtualRoot;
}

export class ThMiniAppFileView {
  readonly virtualRoot: string;
  readonly root: string;
  readonly writable: boolean;
  private readonly limits: ThMiniAppFileViewLimits;
  private readonly followSymbolicLinks: boolean;

  constructor(options: {
    virtualRoot: string;
    root: string;
    writable: boolean;
    limits?: Partial<ThMiniAppFileViewLimits>;
    /** Resolve symlinks inside the view, still rejecting targets outside its canonical root. */
    followSymbolicLinks?: boolean;
  }) {
    this.virtualRoot = options.virtualRoot;
    this.writable = options.writable;
    this.followSymbolicLinks = options.followSymbolicLinks === true;
    this.limits = { ...DEFAULT_TH_MINI_APP_FILE_VIEW_LIMITS, ...options.limits };
    this.root = fs.realpathSync(options.root);
    if (!fs.statSync(this.root).isDirectory()) throw new Error("A th-mini-app file view root must be a directory.");
  }

  private assertWritable() {
    if (!this.writable) {
      throw new ThMiniAppProtocolError("capability_denied", "This th-mini-app file view is read-only.", { path: this.virtualRoot });
    }
  }

  private physical(input: string, options: { allowMissing?: boolean; followFinalSymbolicLink?: boolean } = {}) {
    const virtual = normalizedVirtualPath(input, this.virtualRoot);
    const relative = virtual.slice(this.virtualRoot.length).replace(/^\//, "");
    const segments = relative ? relative.split("/") : [];
    const candidate = path.resolve(this.root, ...(relative ? relative.split("/") : []));
    if (!inside(this.root, candidate)) {
      throw new ThMiniAppProtocolError("capability_denied", "The requested path escapes its capability root.", { path: virtual });
    }
    let current = this.root;
    let missing = false;
    for (const [index, segment] of segments.entries()) {
      current = path.join(current, segment);
      let stat: fs.Stats | undefined;
      try {
        stat = fs.lstatSync(current);
      } catch (error) {
        if (options.allowMissing && error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
          missing = true;
          break;
        }
        throw this.mapFsError(error, virtual);
      }
      if (stat.isSymbolicLink()) {
        if (this.followSymbolicLinks && !(index === segments.length - 1 && options.followFinalSymbolicLink === false)) continue;
        throw new ThMiniAppProtocolError("capability_denied", "Symbolic links are not available in a th-mini-app file view.", { path: virtual });
      }
    }
    let real: string;
    try {
      real = missing ? this.canonicalMissingPath(candidate) : fs.realpathSync(candidate);
    } catch (error) {
      if (options.allowMissing && error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
        try {
          real = this.canonicalMissingPath(candidate);
        } catch (nestedError) {
          throw this.mapFsError(nestedError, virtual);
        }
      } else {
        throw this.mapFsError(error, virtual);
      }
    }
    if (!inside(this.root, real)) {
      throw new ThMiniAppProtocolError("capability_denied", "The requested path escapes its capability root.", { path: virtual });
    }
    return real;
  }

  private canonicalMissingPath(candidate: string) {
    let current = candidate;
    const missing: string[] = [];
    for (;;) {
      try {
        return path.join(fs.realpathSync(current), ...missing);
      } catch (error) {
        if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT") throw error;
        const parent = path.dirname(current);
        if (parent === current) return candidate;
        missing.unshift(path.basename(current));
        current = parent;
      }
    }
  }

  private mapFsError(error: unknown, virtualPath: string): unknown {
    if (error && typeof error === "object" && "code" in error) {
      if (error.code === "ENOENT") return new ThMiniAppProtocolError("capability_denied", "The requested file does not exist.", { path: virtualPath });
      if (error.code === "EACCES" || error.code === "EPERM") return new ThMiniAppProtocolError("capability_denied", "The requested file is not accessible.", { path: virtualPath });
    }
    return error;
  }

  readFile(rawInput: ThMiniAppReadFileInput): ThMiniAppReadFileResult {
    const input = ThMiniAppReadFileInputSchema.parse(rawInput);
    const physical = this.physical(input.path);
    const stat = fs.lstatSync(physical);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new ThMiniAppProtocolError("capability_denied", "Only regular files can be read.", { path: input.path });
    }
    if (stat.size > this.limits.maxReadBytes) {
      throw new ThMiniAppProtocolError("limit_exceeded", "The requested file exceeds the read limit.", { path: input.path });
    }
    const bytes = fs.readFileSync(physical);
    return {
      path: input.path,
      encoding: input.encoding,
      content: bytes.toString(input.encoding === "base64" ? "base64" : "utf8"),
      sizeBytes: bytes.length,
    };
  }

  writeFile(rawInput: ThMiniAppWriteFileInput): { path: string; sizeBytes: number } {
    this.assertWritable();
    const input = ThMiniAppWriteFileInputSchema.parse(rawInput);
    const bytes = Buffer.from(input.content, input.encoding === "base64" ? "base64" : "utf8");
    if (bytes.length > this.limits.maxWriteBytes) {
      throw new ThMiniAppProtocolError("limit_exceeded", "The requested write exceeds the file limit.", { path: input.path });
    }
    const physical = this.physical(input.path, { allowMissing: true, followFinalSymbolicLink: false });
    if (fs.existsSync(physical)) {
      const stat = fs.lstatSync(physical);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new ThMiniAppProtocolError("capability_denied", "Only regular files can be written.", { path: input.path });
      }
    }
    const parent = path.dirname(physical);
    const parentReal = fs.realpathSync(parent);
    if (!inside(this.root, parentReal)) {
      throw new ThMiniAppProtocolError("capability_denied", "The requested write escapes its capability root.", { path: input.path });
    }
    const temporary = path.join(parent, `.${path.basename(physical)}.${process.pid}.${crypto.randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, bytes, { mode: 0o600, flag: "wx" });
      fs.renameSync(temporary, physical);
      fs.chmodSync(physical, 0o600);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
    return { path: input.path, sizeBytes: bytes.length };
  }

  readdir(virtualPath: string): ThMiniAppDirectoryEntry[] {
    const physical = this.physical(virtualPath);
    const stat = fs.lstatSync(physical);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new ThMiniAppProtocolError("capability_denied", "The requested path is not a directory.", { path: virtualPath });
    }
    const entries = fs.readdirSync(physical, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name));
    if (entries.length > this.limits.maxDirectoryEntries) {
      throw new ThMiniAppProtocolError("limit_exceeded", "The directory exceeds the entry limit.", { path: virtualPath });
    }
    return entries.map((entry) => {
      const entryPath = path.join(physical, entry.name);
      let entryStat = fs.lstatSync(entryPath);
      if (entryStat.isSymbolicLink()) {
        if (!this.followSymbolicLinks) {
          throw new ThMiniAppProtocolError("capability_denied", "The directory contains an unsupported file type.", { path: virtualPath });
        }
        const real = fs.realpathSync(entryPath);
        if (!inside(this.root, real)) {
          throw new ThMiniAppProtocolError("capability_denied", "The requested path escapes its capability root.", { path: virtualPath });
        }
        entryStat = fs.statSync(real);
      }
      if (!entryStat.isFile() && !entryStat.isDirectory()) {
        throw new ThMiniAppProtocolError("capability_denied", "The directory contains an unsupported file type.", { path: virtualPath });
      }
      return {
        name: entry.name,
        type: entryStat.isDirectory() ? "directory" : "file",
        sizeBytes: entryStat.isFile() ? entryStat.size : 0,
      } satisfies ThMiniAppDirectoryEntry;
    });
  }

  stat(virtualPath: string): ThMiniAppStatResult {
    const physical = this.physical(virtualPath);
    const stat = fs.lstatSync(physical);
    if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) {
      throw new ThMiniAppProtocolError("capability_denied", "The requested path has an unsupported type.", { path: virtualPath });
    }
    return ThMiniAppStatResultSchema.parse({
      path: virtualPath,
      type: stat.isDirectory() ? "directory" : "file",
      sizeBytes: stat.isFile() ? stat.size : 0,
    });
  }

  remove(virtualPath: string): { removed: boolean } {
    this.assertWritable();
    const physical = this.physical(virtualPath, { followFinalSymbolicLink: false });
    const stat = fs.lstatSync(physical);
    if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) {
      throw new ThMiniAppProtocolError("capability_denied", "The requested path has an unsupported type.", { path: virtualPath });
    }
    if (stat.isDirectory() && fs.readdirSync(physical).length > 0) {
      throw new ThMiniAppProtocolError("capability_denied", "Non-empty directories cannot be removed.", { path: virtualPath });
    }
    fs.rmSync(physical, { recursive: false, force: false });
    return { removed: true };
  }

  mkdir(virtualPath: string, recursive: boolean): { created: boolean } {
    this.assertWritable();
    const physical = this.physical(virtualPath, { allowMissing: true, followFinalSymbolicLink: false });
    if (fs.existsSync(physical)) {
      const stat = fs.lstatSync(physical);
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw new ThMiniAppProtocolError("capability_denied", "The requested path is not a directory.", { path: virtualPath });
      }
      return { created: false };
    }
    if (recursive) fs.mkdirSync(physical, { recursive: true, mode: 0o700 });
    else fs.mkdirSync(physical, { mode: 0o700 });
    return { created: true };
  }

  rename(from: string, to: string): { from: string; to: string } {
    this.assertWritable();
    const source = this.physical(from, { followFinalSymbolicLink: false });
    const destination = this.physical(to, { allowMissing: true, followFinalSymbolicLink: false });
    if (fs.existsSync(destination)) {
      throw new ThMiniAppProtocolError("capability_denied", "The destination already exists.", { path: to });
    }
    fs.renameSync(source, destination);
    return { from, to };
  }

  displayPath(physical: string) {
    return publicVirtualPath(this.virtualRoot, physical, this.root);
  }
}

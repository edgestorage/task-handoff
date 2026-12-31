import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  RuntimeFileContent,
  RuntimeFileDirectoryEntry,
  RuntimeFileDirectoryListing,
  RuntimeFileDrive,
  RuntimeFileDrives,
  RuntimeFileMutationResult,
  RuntimeFileSearchResult,
} from "@task-handoff/protocol/runtime-files";
import { instanceFileAccessScope, RuntimePathError, resolveRuntimePath } from "../web/runtime-path-policy.ts";

const DEFAULT_MAX_FILE_BYTES = 4 * 1024 * 1024;
const DEFAULT_SEARCH_DEPTH = 12;
const DEFAULT_SEARCH_VISITED = 10_000;

export class RuntimeFileError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "RuntimeFileError";
    this.code = code;
  }
}

export class RuntimeFileService {
  readonly base: string;
  private readonly maxFileBytes: number;

  constructor(base: string, options: { maxFileBytes?: number } = {}) {
    try {
      this.base = fs.realpathSync(base);
      if (!fs.statSync(this.base).isDirectory()) throw new RuntimeFileError("RUNTIME_FILES_BASE_INACCESSIBLE", "The session directory is not accessible.");
    } catch (error) {
      if (error instanceof RuntimeFileError) throw error;
      throw new RuntimeFileError("RUNTIME_FILES_BASE_INACCESSIBLE", "The session directory is not accessible.");
    }
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  }

  list(input: string): RuntimeFileDirectoryListing {
    const absolute = this.resolve(input, true);
    const stat = lstatOrThrow(absolute, "The directory could not be inspected.");
    if (!stat.isDirectory()) throw new RuntimeFileError("RUNTIME_FILES_PATH_INVALID", "Directory path does not identify a directory.");
    const entries = this.entriesFor(absolute);
    return { path: absolute, entries, snapshotId: directoryVersion(entries) };
  }

  drives(): RuntimeFileDrives {
    if (instanceFileAccessScope().mode === "instance-directory") {
      return { drives: [rootRuntimeFileDrive(this.base)] };
    }
    return listRuntimeFileDrives();
  }

  search(input: string, query: string, limit = 100): RuntimeFileSearchResult {
    const root = this.resolve(input, true);
    const stat = statOrThrow(root, "The search directory could not be inspected.");
    if (!stat.isDirectory()) throw new RuntimeFileError("RUNTIME_FILES_PATH_INVALID", "Search path does not identify a directory.");
    const normalizedQuery = query.trim().toLocaleLowerCase();
    if (!normalizedQuery) return { entries: [], truncated: false };
    const entries: RuntimeFileSearchResult["entries"] = [];
    const pending: Array<{ absolute: string; depth: number }> = [{ absolute: root, depth: 0 }];
    let visited = 0;
    let truncated = false;
    while (pending.length) {
      const current = pending.shift()!;
      let children: fs.Dirent[];
      try {
        children = fs.readdirSync(current.absolute, { withFileTypes: true });
      } catch {
        continue;
      }
      children.sort((left, right) => left.name.localeCompare(right.name));
      for (const child of children) {
        visited += 1;
        if (visited > DEFAULT_SEARCH_VISITED) return { entries, truncated: true };
        const absolute = path.join(current.absolute, child.name);
        if (child.isSymbolicLink()) continue;
        const kind = child.isDirectory() ? "directory" as const : child.isFile() ? "file" as const : undefined;
        if (!kind) continue;
        if (child.name.toLocaleLowerCase().includes(normalizedQuery)) {
          if (entries.length >= limit) return { entries, truncated: true };
          entries.push({ name: child.name, path: absolute, kind });
        }
        if (kind === "directory" && current.depth < DEFAULT_SEARCH_DEPTH) pending.push({ absolute, depth: current.depth + 1 });
      }
    }
    return { entries, truncated };
  }

  contentPath(input: string) {
    const absolute = this.resolve(input, true);
    const stat = lstatOrThrow(absolute, "The file could not be inspected.");
    if (!stat.isFile() || stat.isSymbolicLink()) throw new RuntimeFileError("RUNTIME_FILES_UNSUPPORTED", "Only regular files can be opened.");
    return absolute;
  }

  read(input: string): RuntimeFileContent {
    const absolute = this.contentPath(input);
    const stat = lstatOrThrow(absolute, "The file could not be inspected.");
    if (stat.size > this.maxFileBytes) throw new RuntimeFileError("RUNTIME_FILES_FILE_TOO_LARGE", `File exceeds ${this.maxFileBytes} bytes.`);
    let buffer: Buffer;
    try {
      buffer = fs.readFileSync(absolute);
    } catch (error) {
      throw runtimeFileErrorFromFs(error, "The file could not be read.");
    }
    if (buffer.includes(0)) throw new RuntimeFileError("RUNTIME_FILES_FILE_BINARY", "Binary files cannot be opened in the text editor.");
    let content: string;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      throw new RuntimeFileError("RUNTIME_FILES_FILE_BINARY", "Binary files cannot be opened in the text editor.");
    }
    return { path: absolute, content, byteLength: buffer.length, version: fileVersion(buffer, stat), mode: fileMode(stat) };
  }

  create(input: { path: string; content?: string; expectedSnapshotId: string }): RuntimeFileMutationResult {
    const absolute = this.resolve(input.path, false);
    const ancestor = nearestExistingAncestor(absolute);
    this.assertSnapshot(ancestor, input.expectedSnapshotId);
    if (fs.existsSync(absolute)) throw new RuntimeFileError("RUNTIME_FILES_FILE_EXISTS", "File already exists.");
    const buffer = textBuffer(input.content ?? "", this.maxFileBytes);
    const parent = path.dirname(absolute);
    if (!fs.existsSync(parent)) {
      try {
        fs.mkdirSync(parent, { recursive: true });
      } catch (error) {
        throw runtimeFileErrorFromFs(error, "The parent directory could not be created.");
      }
    }
    atomicWrite(absolute, buffer);
    return { file: this.read(absolute), snapshotId: this.directorySnapshot(parent) };
  }

  write(input: { path: string; content: string; expectedVersion: string; expectedSnapshotId: string }): RuntimeFileMutationResult {
    const absolute = this.resolve(input.path, true);
    const current = this.read(absolute);
    if (current.version !== input.expectedVersion) throw new RuntimeFileError("RUNTIME_FILES_FILE_STALE", "File changed before it was saved.");
    this.assertSnapshot(path.dirname(absolute), input.expectedSnapshotId);
    const stat = statOrThrow(absolute, "The file permissions could not be inspected.");
    atomicWrite(absolute, textBuffer(input.content, this.maxFileBytes), stat.mode & 0o777);
    return { file: this.read(absolute), snapshotId: this.directorySnapshot(path.dirname(absolute)) };
  }

  rename(input: { path: string; destination: string; expectedVersion: string; expectedSnapshotId: string }): RuntimeFileMutationResult {
    const source = this.resolve(input.path, true);
    const destination = this.resolve(input.destination, false);
    const current = this.read(source);
    if (current.version !== input.expectedVersion) throw new RuntimeFileError("RUNTIME_FILES_FILE_STALE", "File changed before it was renamed.");
    this.assertSnapshot(path.dirname(source), input.expectedSnapshotId);
    if (fs.existsSync(destination)) throw new RuntimeFileError("RUNTIME_FILES_FILE_EXISTS", "Destination already exists.");
    try {
      fs.renameSync(source, destination);
    } catch (error) {
      throw runtimeFileErrorFromFs(error, "The file could not be renamed.");
    }
    return { file: this.read(destination), snapshotId: this.directorySnapshot(path.dirname(destination)) };
  }

  delete(input: { path: string; expectedVersion: string; expectedSnapshotId: string }) {
    const absolute = this.resolve(input.path, true);
    const current = this.read(absolute);
    if (current.version !== input.expectedVersion) throw new RuntimeFileError("RUNTIME_FILES_FILE_STALE", "File changed before it was deleted.");
    this.assertSnapshot(path.dirname(absolute), input.expectedSnapshotId);
    try {
      fs.unlinkSync(absolute);
    } catch (error) {
      throw runtimeFileErrorFromFs(error, "The file could not be deleted.");
    }
    return { snapshotId: this.directorySnapshot(path.dirname(absolute)) } satisfies RuntimeFileMutationResult;
  }

  private resolve(input: string, mustExist: boolean) {
    try {
      return resolveRuntimePath(input, { base: this.base, mustExist });
    } catch (error) {
      if (error instanceof RuntimePathError) throw new RuntimeFileError(error.code, error.message);
      throw error;
    }
  }

  private entriesFor(directory: string) {
    const entries: RuntimeFileDirectoryEntry[] = [];
    let children: fs.Dirent[];
    try {
      children = fs.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      throw runtimeFileErrorFromFs(error, "The directory could not be read.");
    }
    children.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of children) {
      const absolute = path.join(directory, entry.name);
      let kind = entry.isSymbolicLink() ? "symlink" as const : entry.isFile() ? "file" as const : entry.isDirectory() ? "directory" as const : "special" as const;
      let stat: fs.Stats | undefined;
      if (kind === "file" || kind === "special") {
        try {
          stat = fs.lstatSync(absolute);
          kind = stat.isSymbolicLink() ? "symlink" : stat.isFile() ? "file" : stat.isDirectory() ? "directory" : "special";
        } catch {
          // Windows drive roots commonly contain protected or reparse-point
          // children whose metadata cannot be inspected. Keep the entry visible
          // from its directory record instead of failing the entire listing.
          stat = undefined;
        }
      }
      entries.push({
        name: entry.name,
        path: absolute,
        kind,
        traversable: kind === "directory",
        editable: kind === "file" && stat !== undefined && stat.size <= this.maxFileBytes,
        ...(kind === "file" && stat ? { size: stat.size, mode: fileMode(stat) } : {}),
      });
    }
    return entries;
  }

  private directorySnapshot(directory: string) {
    return directoryVersion(this.entriesFor(directory));
  }

  private assertSnapshot(directory: string, expected: string) {
    if (this.directorySnapshot(directory) !== expected) {
      throw new RuntimeFileError("RUNTIME_FILES_STATE_STALE", "Directory changed after the file list was loaded.");
    }
  }
}

function atomicWrite(absolute: string, buffer: Buffer, mode = 0o600) {
  const parent = path.dirname(absolute);
  if (!fs.existsSync(parent)) throw new RuntimeFileError("RUNTIME_FILES_PARENT_MISSING", "Parent directory does not exist.");
  let parentStat: fs.Stats;
  try {
    parentStat = fs.lstatSync(parent);
  } catch (error) {
    throw runtimeFileErrorFromFs(error, "The parent directory could not be inspected.");
  }
  if (!parentStat.isDirectory()) throw new RuntimeFileError("RUNTIME_FILES_PARENT_MISSING", "Parent directory does not exist.");
  const temporary = path.join(parent, `.${path.basename(absolute)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  try {
    try {
      fs.writeFileSync(temporary, buffer, { mode: 0o600, flag: "wx" });
      fs.renameSync(temporary, absolute);
      fs.chmodSync(absolute, mode);
    } catch (error) {
      throw runtimeFileErrorFromFs(error, "The file could not be written.");
    }
  } finally {
    try { fs.rmSync(temporary, { force: true }); } catch {}
  }
}

function nearestExistingAncestor(absolute: string) {
  let current = path.dirname(absolute);
  for (;;) {
    try {
      const stat = fs.lstatSync(current);
      if (!stat.isDirectory()) throw new RuntimeFileError("RUNTIME_FILES_PARENT_MISSING", "Parent directory does not exist.");
      return current;
    } catch (error) {
      if (error instanceof RuntimeFileError) throw error;
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw runtimeFileErrorFromFs(error, "The parent directory could not be inspected.");
      }
      const parent = path.dirname(current);
      if (parent === current) throw new RuntimeFileError("RUNTIME_FILES_PARENT_MISSING", "Parent directory does not exist.");
      current = parent;
    }
  }
}

export function listRuntimeFileDrives(options: {
  platform?: NodeJS.Platform;
  isAccessibleDirectory?: (directory: string) => boolean;
} = {}): RuntimeFileDrives {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return { drives: [{ name: "/", path: "/" }] };
  const isAccessibleDirectory = options.isAccessibleDirectory ?? accessibleDirectory;
  const drives: RuntimeFileDrive[] = [];
  for (let code = "A".charCodeAt(0); code <= "Z".charCodeAt(0); code += 1) {
    const name = `${String.fromCharCode(code)}:`;
    if (!isAccessibleDirectory(`${name}\\`)) continue;
    drives.push({ name, path: `${name}/` });
  }
  return { drives };
}

function accessibleDirectory(directory: string) {
  let handle: fs.Dir | undefined;
  try {
    handle = fs.opendirSync(directory);
    return true;
  } catch {
    return false;
  } finally {
    try { handle?.closeSync(); } catch {}
  }
}

function rootRuntimeFileDrive(directory: string): RuntimeFileDrive {
  const normalized = directory.replaceAll("\\", "/");
  const drive = /^([a-zA-Z]:)(?:\/|$)/.exec(normalized);
  if (!drive) return { name: "/", path: "/" };
  const name = drive[1];
  return { name, path: `${name}/` };
}

function lstatOrThrow(target: string, message: string) {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    throw runtimeFileErrorFromFs(error, message);
  }
}

function statOrThrow(target: string, message: string) {
  try {
    return fs.statSync(target);
  } catch (error) {
    throw runtimeFileErrorFromFs(error, message);
  }
}

function runtimeFileErrorFromFs(error: unknown, fallbackMessage: string) {
  if (error instanceof RuntimeFileError) return error;
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  if (code === "ENOENT" || code === "ENOTDIR") return new RuntimeFileError("RUNTIME_FILES_FILE_NOT_FOUND", "The requested file or directory does not exist.");
  if (code === "EACCES" || code === "EPERM" || code === "EBUSY") return new RuntimeFileError("RUNTIME_FILES_PATH_INACCESSIBLE", "The requested path is not accessible.");
  return new RuntimeFileError("RUNTIME_FILES_OPERATION_FAILED", fallbackMessage);
}

function textBuffer(content: string, maxBytes: number) {
  if (content.includes("\0")) throw new RuntimeFileError("RUNTIME_FILES_FILE_BINARY", "Text content cannot contain NUL bytes.");
  const buffer = Buffer.from(content, "utf8");
  if (buffer.length > maxBytes) throw new RuntimeFileError("RUNTIME_FILES_FILE_TOO_LARGE", `File exceeds ${maxBytes} bytes.`);
  return buffer;
}

function fileMode(stat: fs.Stats) {
  return { executable: Boolean(stat.mode & 0o111), gitMode: stat.mode & 0o111 ? "100755" as const : "100644" as const };
}

function fileVersion(buffer: Buffer, stat: fs.Stats) {
  return `version:${crypto.createHash("sha256").update(buffer).update(String(stat.mode & 0o777)).digest("hex")}`;
}

function directoryVersion(entries: RuntimeFileDirectoryEntry[]) {
  return `snapshot:${crypto.createHash("sha256").update(JSON.stringify(entries)).digest("hex")}`;
}

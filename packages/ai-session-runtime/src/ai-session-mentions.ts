import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  AiSessionCreationMentionFileSearchSchema,
  AiSessionMentionCatalogSchema,
  AiSessionMentionFileSearchSchema,
  type AiSessionMentionCandidate,
  type AiSessionMentionCatalog,
  type AiSessionCreationMentionFileSearch,
  type AiSessionMentionFileSearch,
  type AiSessionStatus,
} from "@task-handoff/protocol/ai-sessions";
import { aiSessionControlError } from "./ai-session-control";

const execFileAsync = promisify(execFile);
const DEFAULT_MAX_INDEX_ENTRIES = 20_000;
const DEFAULT_MAX_CANDIDATES = 200;
const DEFAULT_CACHE_TTL_MS = 2_000;
const DEFAULT_GIT_TIMEOUT_MS = 2_000;
const IGNORED_DIRECTORIES = new Set([".git", ".next", ".cache", "node_modules", "dist", "build", "target"]);

type WorkspaceEntry = Pick<AiSessionMentionCandidate, "kind" | "name" | "path">;
type WorkspaceIndex = { entries: WorkspaceEntry[]; complete: boolean };
type WorkspaceMentionSourceOptions = {
  maxIndexEntries?: number;
  maxCandidates?: number;
  cacheTtlMs?: number;
  gitTimeoutMs?: number;
};

export interface AiSessionStructuredMentionSource {
  catalog(session: AiSessionStatus): Promise<AiSessionMentionCatalog>;
  searchFiles?(session: AiSessionStatus, query: string): Promise<AiSessionMentionFileSearch>;
}

export class AiSessionMentionService {
  private readonly structuredSources = new Map<string, AiSessionStructuredMentionSource>();
  private readonly workspace: WorkspaceMentionSource;

  constructor(workspace = new WorkspaceMentionSource()) {
    this.workspace = workspace;
  }

  register(agent: string, source: AiSessionStructuredMentionSource) {
    this.structuredSources.set(agent, source);
  }

  catalog(session: AiSessionStatus): Promise<AiSessionMentionCatalog> {
    return this.structuredSources.get(session.agent)?.catalog(session) ?? this.workspace.catalog(session);
  }

  searchFiles(session: AiSessionStatus, query: string): Promise<AiSessionMentionFileSearch> {
    return this.structuredSources.get(session.agent)?.searchFiles?.(session, query)
      ?? this.workspace.searchFiles(session, query);
  }

  searchWorkspaceFiles(cwd: string, query: string): Promise<AiSessionCreationMentionFileSearch> {
    return this.workspace.searchWorkspaceFiles(cwd, query);
  }
}

export class WorkspaceMentionSource {
  private readonly cache = new Map<string, { expiresAt: number; index: WorkspaceIndex }>();
  private readonly options: WorkspaceMentionSourceOptions;

  constructor(options: WorkspaceMentionSourceOptions = {}) {
    this.options = options;
  }

  async catalog(session: AiSessionStatus): Promise<AiSessionMentionCatalog> {
    const cwd = workspaceCwd(session);
    return AiSessionMentionCatalogSchema.parse({
      sessionId: session.id,
      providerSessionId: session.providerSessionId || session.id,
      cwd,
      candidates: [],
      diagnostics: [],
    });
  }

  async searchFiles(session: AiSessionStatus, query: string): Promise<AiSessionMentionFileSearch> {
    const cwd = workspaceCwd(session);
    const result = await this.search(cwd, query);
    return AiSessionMentionFileSearchSchema.parse({
      sessionId: session.id,
      ...result,
    });
  }

  async searchWorkspaceFiles(cwd: string, query: string): Promise<AiSessionCreationMentionFileSearch> {
    const resolvedCwd = workspaceDirectory(cwd);
    return AiSessionCreationMentionFileSearchSchema.parse(await this.search(resolvedCwd, query));
  }

  private async search(cwd: string, query: string) {
    const index = await this.index(cwd);
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const maxCandidates = this.options.maxCandidates ?? DEFAULT_MAX_CANDIDATES;
    const matches: Array<{ entry: WorkspaceEntry; score: number }> = [];
    for (const entry of index.entries) {
      const score = mentionScore(entry, normalizedQuery);
      if (score !== undefined) matches.push({ entry, score });
    }
    matches.sort((left, right) => left.score - right.score || left.entry.path.localeCompare(right.entry.path));
    return {
      cwd,
      query: query.trim(),
      requestId: `mention_${randomUUID().replace(/-/g, "").slice(0, 20)}`,
      candidates: matches.slice(0, maxCandidates).map((match) => match.entry),
      complete: index.complete && matches.length <= maxCandidates,
    };
  }

  invalidate(cwd?: string) {
    if (cwd === undefined) this.cache.clear();
    else this.cache.delete(path.resolve(cwd));
  }

  private async index(cwd: string) {
    const cached = this.cache.get(cwd);
    if (cached && cached.expiresAt > Date.now()) return cached.index;
    const maxEntries = this.options.maxIndexEntries ?? DEFAULT_MAX_INDEX_ENTRIES;
    const gitIndex = await gitWorkspaceIndex(cwd, maxEntries, this.options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS);
    const index = gitIndex || await walkWorkspaceIndex(cwd, maxEntries);
    const ttl = this.options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    if (ttl > 0) this.cache.set(cwd, { expiresAt: Date.now() + ttl, index });
    while (this.cache.size > 32) this.cache.delete(this.cache.keys().next().value!);
    return index;
  }
}

function workspaceCwd(session: AiSessionStatus) {
  if (!session.cwd) {
    throw aiSessionControlError("AI_SESSION_CWD_NOT_FOUND", "AI session has no accessible working directory.", 409);
  }
  return workspaceDirectory(session.cwd);
}

function workspaceDirectory(cwd: string) {
  if (!path.isAbsolute(cwd)) {
    throw aiSessionControlError("AI_SESSION_CWD_NOT_FOUND", "AI session has no accessible working directory.", 409);
  }
  let resolved: string;
  try {
    resolved = fs.realpathSync(cwd);
  } catch {
    throw aiSessionControlError("AI_SESSION_CWD_NOT_FOUND", "AI session working directory does not exist.", 409);
  }
  if (!fs.statSync(resolved).isDirectory()) {
    throw aiSessionControlError("AI_SESSION_CWD_INVALID", "AI session working directory is not a directory.", 409);
  }
  return resolved;
}

async function gitWorkspaceIndex(cwd: string, maxEntries: number, timeout: number): Promise<WorkspaceIndex | undefined> {
  try {
    const { stdout } = await execFileAsync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout,
      windowsHide: true,
    });
    const paths = String(stdout).split("\0").map(normalizeRelativePath)
      .filter((value): value is string => Boolean(value));
    return workspaceIndexFromPaths(await existingWorkspacePaths(cwd, paths), maxEntries);
  } catch {
    return undefined;
  }
}

async function existingWorkspacePaths(cwd: string, paths: string[]) {
  const existing: string[] = [];
  for (let start = 0; start < paths.length; start += 64) {
    const chunk = await Promise.all(paths.slice(start, start + 64).map(async (relativePath) => {
      try {
        const stat = await fs.promises.lstat(path.join(cwd, relativePath));
        return stat.isFile() || stat.isDirectory() ? relativePath : undefined;
      } catch {
        return undefined;
      }
    }));
    existing.push(...chunk.filter((value): value is string => Boolean(value)));
  }
  return existing;
}

function workspaceIndexFromPaths(paths: string[], maxEntries: number): WorkspaceIndex {
  const entries = new Map<string, WorkspaceEntry>();
  let complete = true;
  for (const value of paths) {
    const relativePath = normalizeRelativePath(value);
    if (!relativePath) continue;
    const segments = relativePath.split("/");
    for (let index = 1; index < segments.length; index += 1) {
      const directoryPath = segments.slice(0, index).join("/");
      addEntry(entries, { kind: "directory", name: segments[index - 1]!, path: directoryPath });
      if (entries.size >= maxEntries) {
        complete = false;
        break;
      }
    }
    if (entries.size >= maxEntries) break;
    addEntry(entries, { kind: "file", name: segments.at(-1)!, path: relativePath });
    if (entries.size >= maxEntries) {
      complete = false;
      break;
    }
  }
  return { entries: [...entries.values()], complete };
}

async function walkWorkspaceIndex(cwd: string, maxEntries: number): Promise<WorkspaceIndex> {
  const entries = new Map<string, WorkspaceEntry>();
  const pending = [{ absolutePath: cwd, relativePath: "" }];
  let complete = true;
  while (pending.length) {
    const current = pending.shift()!;
    let children: fs.Dirent[];
    try {
      children = await fs.promises.readdir(current.absolutePath, { withFileTypes: true });
    } catch {
      complete = false;
      continue;
    }
    children.sort((left, right) => left.name.localeCompare(right.name));
    for (const child of children) {
      if (child.isSymbolicLink()) continue;
      const relativePath = current.relativePath ? `${current.relativePath}/${child.name}` : child.name;
      if (child.isDirectory()) {
        if (IGNORED_DIRECTORIES.has(child.name)) continue;
        addEntry(entries, { kind: "directory", name: child.name, path: relativePath });
        pending.push({ absolutePath: path.join(current.absolutePath, child.name), relativePath });
      } else if (child.isFile()) {
        addEntry(entries, { kind: "file", name: child.name, path: relativePath });
      }
      if (entries.size >= maxEntries) {
        complete = false;
        return { entries: [...entries.values()], complete };
      }
    }
  }
  return { entries: [...entries.values()], complete };
}

function addEntry(entries: Map<string, WorkspaceEntry>, entry: WorkspaceEntry) {
  const key = `${entry.kind}\u0000${entry.path}`;
  if (entries.has(key)) return;
  entries.set(key, entry);
}

function normalizeRelativePath(value: string) {
  const normalized = value.trim().replace(/\\/g, "/").replace(/^\.\/+/, "");
  if (!normalized || normalized.startsWith("/") || normalized.split("/").includes("..")) return undefined;
  return normalized;
}

function mentionScore(entry: WorkspaceEntry, query: string) {
  if (!query) return 0;
  const name = entry.name.toLocaleLowerCase();
  const entryPath = entry.path.toLocaleLowerCase();
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.includes(query)) return 2;
  if (entryPath.includes(query)) return 3;
  const gaps = subsequenceGaps(entryPath, query);
  return gaps === undefined ? undefined : 4 + gaps / 10_000;
}

function subsequenceGaps(value: string, query: string) {
  let queryIndex = 0;
  let gaps = 0;
  for (let valueIndex = 0; valueIndex < value.length && queryIndex < query.length; valueIndex += 1) {
    if (value[valueIndex] === query[queryIndex]) queryIndex += 1;
    else if (queryIndex > 0) gaps += 1;
  }
  return queryIndex === query.length ? gaps : undefined;
}

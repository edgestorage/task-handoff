import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import writeFileAtomic from "write-file-atomic";
import {
  AI_SESSION_HISTORY_DEFAULT_LIMIT,
  AI_SESSION_HISTORY_MAX_LIMIT,
  AiSessionHistoryIndexSchema,
  AiSessionHistoryDetailSchema,
  AiSessionHistoryItemSchema,
  AiSessionHistoryTurnSchema,
  normalizeAiSessionLineage,
  type AiSessionHistoryDetail,
  type AiSessionHistoryIndex,
  type AiSessionHistoryItem,
  type AiSessionHistoryTurn,
} from "@task-handoff/protocol/ai-sessions";
import { aiSessionSubtreePostorder, deriveAiSessionForest } from "@task-handoff/protocol/ai-session-hierarchy";
import type { TaskHandoffStoragePaths } from "@task-handoff/core/storage/paths";

const HISTORY_INDEX_FIELDS = new Set(["schemaVersion", "items"]);
const HISTORY_ITEM_FIELDS = new Set([
  "id",
  "agent",
  "creationSource",
  "providerSessionId",
  "lineage",
  "modelSelection",
  "reasoningEffort",
  "storyId",
  "title",
  "colorTags",
  "pinned",
  "userPrompt",
  "lastMessage",
  "cwd",
  "cwdFolderId",
  "lastActiveAt",
  "archivedAt",
]);
const HISTORY_TURN_FIELDS = new Set([
  "goalTriggerObjective",
  "id",
  "providerTurnId",
  "userPrompt",
  "userMessages",
  "status",
  "phase",
  "summary",
  "lastMessage",
  "contextCompactions",
  "startedAt",
  "updatedAt",
  "completedAt",
]);

export type AiSessionHistoryWarning = {
  kind: "index" | "item" | "detail";
  id: string;
  reason: string;
};

export type AiSessionHistoryStoreOptions = {
  limit?: number;
  onWarning?: (warning: AiSessionHistoryWarning) => void;
  onRemove?: (sessionId: string) => void;
};

function historyLimit(value: number | undefined) {
  return Number.isInteger(value) && value !== undefined && value >= 1 && value <= AI_SESSION_HISTORY_MAX_LIMIT
    ? value
    : AI_SESSION_HISTORY_DEFAULT_LIMIT;
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function knownFields(record: Record<string, unknown>, fields: ReadonlySet<string>) {
  return Object.fromEntries([...fields].filter((field) => Object.prototype.hasOwnProperty.call(record, field)).map((field) => [field, record[field]]));
}

function providerIdentity(item: Pick<AiSessionHistoryItem, "agent" | "providerSessionId">) {
  return `${item.agent}:${item.providerSessionId}`;
}

export function sortAndLimitAiSessionHistory(
  items: readonly AiSessionHistoryItem[],
  limit = AI_SESSION_HISTORY_DEFAULT_LIMIT,
) {
  const sorted = [...items].sort((left, right) => (
    Date.parse(right.lastActiveAt) - Date.parse(left.lastActiveAt)
    || Date.parse(right.archivedAt) - Date.parse(left.archivedAt)
    || left.id.localeCompare(right.id)
  ));
  const ids = new Set<string>();
  const providerIds = new Set<string>();
  const deduplicated: AiSessionHistoryItem[] = [];
  for (const item of sorted) {
    const providerId = providerIdentity(item);
    if (ids.has(item.id) || providerIds.has(providerId)) continue;
    ids.add(item.id);
    providerIds.add(providerId);
    deduplicated.push(item);
  }
  const records = deduplicated.map((item) => ({ ...item, updatedAt: item.lastActiveAt }));
  const forest = deriveAiSessionForest(records);
  const retainedIds = new Set<string>();
  let retainedRoots = 0;
  for (const root of forest.roots) {
    if (root.session.lineage?.kind === "subagent") {
      for (const node of aiSessionSubtreePostorder(forest, root.session.id)) retainedIds.add(node.session.id);
      continue;
    }
    if (retainedRoots >= historyLimit(limit)) continue;
    retainedRoots += 1;
    for (const node of aiSessionSubtreePostorder(forest, root.session.id)) retainedIds.add(node.session.id);
  }
  return deduplicated.filter((item) => retainedIds.has(item.id));
}

export function sanitizeAiSessionHistoryIndex(
  value: unknown,
  onWarning?: (warning: AiSessionHistoryWarning) => void,
  limit = AI_SESSION_HISTORY_DEFAULT_LIMIT,
): AiSessionHistoryIndex {
  const record = recordValue(value);
  if (!record) {
    onWarning?.({ kind: "index", id: "index", reason: "invalid index replaced with an empty index" });
    return AiSessionHistoryIndexSchema.parse({});
  }
  const unknownIndexFields = Object.keys(record).filter((field) => !HISTORY_INDEX_FIELDS.has(field));
  if (unknownIndexFields.length) {
    onWarning?.({ kind: "index", id: "index", reason: `unknown fields ignored: ${unknownIndexFields.join(", ")}` });
  }
  const sourceItems = Array.isArray(record.items) ? record.items : [];
  if (!Array.isArray(record.items) && record.items !== undefined) {
    onWarning?.({ kind: "index", id: "index", reason: "invalid items replaced with an empty list" });
  }
  const items = sourceItems.flatMap((value, index) => {
    const item = recordValue(value);
    const id = typeof item?.id === "string" && item.id.trim() ? item.id.trim() : `item[${index}]`;
    if (!item) {
      onWarning?.({ kind: "item", id, reason: "invalid item removed" });
      return [];
    }
    const lineage = normalizeAiSessionLineage(item.lineage);
    const candidate = {
      ...knownFields(item, HISTORY_ITEM_FIELDS),
      creationSource: item.creationSource === "ai-session" ? "ai-session" : "app-session",
      ...(lineage ? { lineage } : {}),
    };
    const parsed = AiSessionHistoryItemSchema.safeParse(candidate);
    if (!parsed.success) {
      onWarning?.({ kind: "item", id, reason: "item failed current schema and was removed" });
      return [];
    }
    if (Object.keys(item).some((field) => !HISTORY_ITEM_FIELDS.has(field))) {
      onWarning?.({ kind: "item", id, reason: "unknown or legacy fields ignored" });
    }
    return [parsed.data];
  });
  const normalized = sortAndLimitAiSessionHistory(items, limit);
  if (normalized.length < items.length) {
    onWarning?.({ kind: "index", id: "index", reason: "duplicate or excess items removed" });
  }
  return AiSessionHistoryIndexSchema.parse({ schemaVersion: 1, items: normalized });
}

export class AiSessionHistoryStore {
  private readonly filePath: string;
  private readonly onWarning?: (warning: AiSessionHistoryWarning) => void;
  private readonly onRemove?: (sessionId: string) => void;
  private limit: number;

  constructor(paths: Pick<TaskHandoffStoragePaths, "dataDir">, options: AiSessionHistoryStoreOptions = {}) {
    this.filePath = path.join(paths.dataDir, "ai-session-history", "index.json");
    this.onWarning = options.onWarning;
    this.onRemove = options.onRemove;
    this.limit = historyLimit(options.limit);
  }

  path() {
    return this.filePath;
  }

  retentionLimit() {
    return this.limit;
  }

  setRetentionLimit(limit: number) {
    const nextLimit = historyLimit(limit);
    if (nextLimit !== limit) throw new Error(`AI session history limit must be an integer between 1 and ${AI_SESSION_HISTORY_MAX_LIMIT}.`);
    const current = this.list();
    const retained = sortAndLimitAiSessionHistory(current, nextLimit);
    const removed = current.filter((item) => !retained.some((candidate) => candidate.id === item.id));
    if (removed.length) {
      this.saveIndex({ schemaVersion: 1, items: retained });
    }
    // A failed index commit must not publish a destructive policy that a
    // later list() could apply implicitly. Cleanup follows the durable index.
    this.limit = nextLimit;
    this.removeEntries(removed.map((item) => item.id));
    return { limit: this.limit, removed };
  }

  list() {
    const loaded = this.load();
    if (loaded.rewrite) {
      this.saveIndex(loaded.index);
      this.removeEntries(loaded.removedIds);
    }
    return loaded.index.items;
  }

  get(id: string) {
    return this.list().find((item) => item.id === id);
  }

  async searchIndex(maxBytes: number) {
    const raw = await readSearchJson(this.filePath, maxBytes);
    return raw === undefined ? [] : sanitizeAiSessionHistoryIndex(raw, undefined, this.limit).items;
  }

  async searchTurns(item: AiSessionHistoryItem, maxBytes: number) {
    const raw = await readSearchJson(this.detailPath(item.id), maxBytes);
    if (raw === undefined) return [];
    return this.sanitizeDetail(item, raw, false).detail.turns;
  }

  detail(id: string): AiSessionHistoryDetail | undefined {
    const item = this.get(id);
    if (!item) return undefined;
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.detailPath(id), "utf8"));
    } catch (error: unknown) {
      const missing = error && typeof error === "object" && "code" in error && error.code === "ENOENT";
      this.onWarning?.({ kind: "detail", id, reason: `${missing ? "missing" : "unreadable"} detail replaced with empty turns` });
      return AiSessionHistoryDetailSchema.parse({ item, turns: [] });
    }
    const sanitized = this.sanitizeDetail(item, raw);
    if (sanitized.rewrite) this.saveDetail(sanitized.detail);
    return sanitized.detail;
  }

  upsert(item: AiSessionHistoryItem, turns?: readonly AiSessionHistoryTurn[]) {
    const parsed = AiSessionHistoryItemSchema.parse(item);
    const current = this.list();
    const items = sortAndLimitAiSessionHistory([
      parsed,
      ...current.filter((entry) => entry.id !== parsed.id && providerIdentity(entry) !== providerIdentity(parsed)),
    ], this.limit);
    const indexChanged = JSON.stringify(items) !== JSON.stringify(current);
    const previousIndex = turns && indexChanged ? this.readOptionalFile(this.filePath) : undefined;
    const detailPath = this.detailPath(parsed.id);
    const previousDetail = turns && indexChanged ? this.readOptionalFile(detailPath) : undefined;
    try {
      if (turns) this.saveDetail(AiSessionHistoryDetailSchema.parse({ item: parsed, turns: [...turns].slice(-50) }));
      if (indexChanged) this.saveIndex({ schemaVersion: 1, items });
    } catch (error) {
      // Either atomic writer can report an error after replacing its file.
      // Restore the old body only while the old index is confirmed; otherwise
      // retain the body paired with the committed/uncertain index.
      if (turns && indexChanged && this.fileStillMatches(this.filePath, previousIndex)) {
        try {
          if (previousDetail) writeFileAtomic.sync(detailPath, previousDetail, { mode: 0o600 });
          else fs.rmSync(detailPath, { force: true });
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], "AI session history commit and detail rollback failed", { cause: error });
        }
      }
      throw error;
    }
    this.removeEntries(current.filter((entry) => !items.some((next) => next.id === entry.id)).map((entry) => entry.id));
    return parsed;
  }

  private readOptionalFile(filePath: string): Buffer | undefined {
    try { return fs.readFileSync(filePath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  private fileStillMatches(filePath: string, previous: Buffer | undefined) {
    try {
      const current = this.readOptionalFile(filePath);
      return previous ? Boolean(current?.equals(previous)) : current === undefined;
    } catch {
      // The commit already failed. Preserve the new body if its authority
      // cannot be verified, and propagate that original failure to the caller.
      this.onWarning?.({ kind: "index", id: "index", reason: "failed commit state could not be verified; detail retained" });
      return false;
    }
  }

  remove(id: string) {
    return this.removeSubtrees([id], true);
  }

  /** Removes an entry from archived history without releasing resources now owned by the active session. */
  activate(id: string) {
    return this.removeByIds([id], false);
  }

  removeIdentity(agent: AiSessionHistoryItem["agent"], providerSessionId: string) {
    const item = this.list().find((candidate) => providerIdentity(candidate) === `${agent}:${providerSessionId}`);
    return item ? this.removeSubtrees([item.id], true) : false;
  }

  /** Removes an identity from archived history without releasing resources now owned by the active session. */
  activateIdentity(agent: AiSessionHistoryItem["agent"], providerSessionId: string) {
    return this.removeByIdentity(agent, providerSessionId, false);
  }

  private removeByIds(ids: readonly string[], releaseResources: boolean) {
    const removedIds = new Set(ids);
    const items = this.list();
    const next = items.filter((item) => !removedIds.has(item.id));
    if (next.length === items.length) return false;
    this.saveIndex({ schemaVersion: 1, items: next });
    this.removeEntries(items.filter((item) => removedIds.has(item.id)).map((item) => item.id), releaseResources);
    return true;
  }

  private removeSubtrees(ids: readonly string[], releaseResources: boolean) {
    const items = this.list();
    const forest = deriveAiSessionForest(items.map((item) => ({ ...item, updatedAt: item.lastActiveAt })));
    const subtreeIds = new Set(ids.flatMap((id) => aiSessionSubtreePostorder(forest, id).map((node) => node.session.id)));
    return subtreeIds.size ? this.removeByIds([...subtreeIds], releaseResources) : false;
  }

  private removeByIdentity(agent: AiSessionHistoryItem["agent"], providerSessionId: string, releaseResources: boolean) {
    const items = this.list();
    const identity = `${agent}:${providerSessionId}`;
    const next = items.filter((item) => providerIdentity(item) !== identity);
    if (next.length === items.length) return false;
    this.saveIndex({ schemaVersion: 1, items: next });
    this.removeEntries(items.filter((item) => providerIdentity(item) === identity).map((item) => item.id), releaseResources);
    return true;
  }

  private load(): { index: AiSessionHistoryIndex; rewrite: boolean; removedIds: string[] } {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
    } catch (error: unknown) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
        return { index: AiSessionHistoryIndexSchema.parse({}), rewrite: false, removedIds: [] };
      }
      this.onWarning?.({ kind: "index", id: "index", reason: "unreadable index replaced with an empty index" });
      return { index: AiSessionHistoryIndexSchema.parse({}), rewrite: false, removedIds: [] };
    }
    const index = sanitizeAiSessionHistoryIndex(raw, this.onWarning, this.limit);
    const retainedIds = new Set(index.items.map((item) => item.id));
    const source = recordValue(raw);
    const removedIds = (Array.isArray(source?.items) ? source.items : [])
      .flatMap((item) => {
        const record = recordValue(item);
        return typeof record?.id === "string" && record.id.trim() && !retainedIds.has(record.id.trim())
          ? [record.id.trim()]
          : [];
      });
    return { index, rewrite: JSON.stringify(raw) !== JSON.stringify(index), removedIds };
  }

  private saveIndex(index: AiSessionHistoryIndex) {
    const normalized = AiSessionHistoryIndexSchema.parse({
      schemaVersion: 1,
      items: sortAndLimitAiSessionHistory(index.items, this.limit),
    });
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    writeFileAtomic.sync(this.filePath, `${JSON.stringify(normalized, null, 2)}\n`, { mode: 0o600 });
  }

  private sanitizeDetail(item: AiSessionHistoryItem, value: unknown, repair = true): { detail: AiSessionHistoryDetail; rewrite: boolean } {
    const record = recordValue(value);
    if (!record || recordValue(record.item)?.id !== item.id || !Array.isArray(record.turns)) {
      this.onWarning?.({ kind: "detail", id: item.id, reason: "invalid detail replaced with empty turns" });
      return { detail: AiSessionHistoryDetailSchema.parse({ item, turns: [] }), rewrite: true };
    }
    const turns = record.turns.flatMap((value, index) => {
      const turn = recordValue(value);
      const parsed = turn ? AiSessionHistoryTurnSchema.safeParse(knownFields(turn, HISTORY_TURN_FIELDS)) : undefined;
      if (!parsed?.success) {
        this.onWarning?.({ kind: "detail", id: item.id, reason: `invalid turn[${index}] removed` });
        return [];
      }
      return [parsed.data];
    }).slice(-50);
    const detail = AiSessionHistoryDetailSchema.parse({ item, turns });
    return { detail, rewrite: repair && JSON.stringify(value) !== JSON.stringify(detail) };
  }

  private detailPath(id: string) {
    const file = `${crypto.createHash("sha256").update(id).digest("hex")}.json`;
    return path.join(path.dirname(this.filePath), "details", file);
  }

  private saveDetail(detail: AiSessionHistoryDetail) {
    const filePath = this.detailPath(detail.item.id);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileAtomic.sync(filePath, `${JSON.stringify(detail, null, 2)}\n`, { mode: 0o600 });
  }

  private removeDetails(ids: readonly string[]) {
    for (const id of ids) {
      try {
        fs.unlinkSync(this.detailPath(id));
      } catch (error: unknown) {
        if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) {
          this.onWarning?.({ kind: "detail", id, reason: "detail cleanup failed" });
        }
      }
    }
  }

  private removeEntries(ids: readonly string[], releaseResources = true) {
    this.removeDetails(ids);
    if (releaseResources) for (const id of new Set(ids)) this.onRemove?.(id);
  }
}

async function readSearchJson(filePath: string, maxBytes: number): Promise<unknown> {
  const file = await fs.promises.open(filePath, "r").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!file) return;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw new Error("Search file exceeds budget");
    const data = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error("Search file changed during read");
    return JSON.parse(data.toString("utf8", 0, offset));
  } finally {
    await file.close();
  }
}

import { and, eq, getTableColumns, isNotNull, sql } from "drizzle-orm";
import type { ThMiniAppCatalogDocument } from "@task-handoff/protocol/th-mini-app-catalog";
import type {
  ControlPlaneThMiniAppCatalogDeleteResult,
  ControlPlaneThMiniAppCatalogRepository,
  ControlPlaneThMiniAppCatalogSourceResult,
} from "../../persistence/database/repository.ts";
import {
  ThMiniAppCatalogSnapshotRecordSchema,
  ThMiniAppCatalogSourceRecordSchema,
  type ThMiniAppCatalogSnapshotRecord,
  type ThMiniAppCatalogSourceRecord,
} from "../../persistence/database/th-mini-app-catalog-records.ts";

type ThMiniAppCatalogTables = {
  sources: any;
  revisions: any;
};

const REVISION_SCOPE = "th-mini-app-catalog";

function catalogRepositoryError(code: string, message: string, statusCode = 409) {
  return Object.assign(new Error(message), { code, statusCode });
}

function sourceFromRow(row: Record<string, unknown>): ThMiniAppCatalogSourceRecord {
  return ThMiniAppCatalogSourceRecordSchema.parse({
    ...row,
    lastAttemptAt: row.lastAttemptAt ?? undefined,
    lastSuccessAt: row.lastSuccessAt ?? undefined,
    lastError: row.lastError ?? undefined,
  });
}

function snapshotFromRow(row: Record<string, unknown>): ThMiniAppCatalogSnapshotRecord {
  return ThMiniAppCatalogSnapshotRecordSchema.parse(row);
}

async function readRevision(db: any, tables: ThMiniAppCatalogTables) {
  const rows = await db.select({ revision: tables.revisions.revision }).from(tables.revisions)
    .where(eq(tables.revisions.scope, REVISION_SCOPE))
    .limit(1);
  return Number(rows[0]?.revision ?? 0);
}

async function advanceRevision(db: any, tables: ThMiniAppCatalogTables) {
  const rows = await db.insert(tables.revisions)
    .values({ scope: REVISION_SCOPE, revision: 1 })
    .onConflictDoUpdate({
      target: tables.revisions.scope,
      set: { revision: sql`${tables.revisions.revision} + 1` },
    })
    .returning({ revision: tables.revisions.revision });
  return Number(rows[0]?.revision ?? 1);
}

function sameDocument(left: ThMiniAppCatalogDocument | undefined, right: ThMiniAppCatalogDocument) {
  return Boolean(left) && canonicalJson(left) === canonicalJson(right);
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function sourceValues(record: ThMiniAppCatalogSourceRecord) {
  return {
    id: record.id,
    kind: record.kind,
    url: record.url,
    enabled: record.enabled,
    status: record.status,
    lastAttemptAt: record.lastAttemptAt ?? null,
    lastSuccessAt: record.lastSuccessAt ?? null,
    lastError: record.lastError ?? null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function normalizeUniqueError(error: unknown) {
  const record = error && typeof error === "object" ? error as { code?: unknown; message?: unknown; cause?: unknown } : {};
  const code = typeof record.code === "string" ? record.code : "";
  const message = typeof record.message === "string" ? record.message : "";
  const nested = record.cause && typeof record.cause === "object" ? record.cause as { code?: unknown; message?: unknown } : {};
  if (code === "23505" || /UNIQUE constraint failed/i.test(message)
    || nested.code === "23505" || /UNIQUE constraint failed/i.test(String(nested.message || ""))) {
    throw catalogRepositoryError("TH_MINI_APP_CATALOG_SOURCE_DUPLICATE", "A catalog source with this normalized URL already exists.", 409);
  }
  throw error;
}

export function createThMiniAppCatalogRepository(
  db: any,
  tables: ThMiniAppCatalogTables,
): ControlPlaneThMiniAppCatalogRepository {
  const transaction = <T>(operation: (transaction: any) => Promise<T>) => db.transaction(operation);
  const { document: documentColumn, ...sourceColumns } = getTableColumns(tables.sources);
  const snapshotColumns = { sourceId: tables.sources.id, document: documentColumn, fetchedAt: tables.sources.lastSuccessAt };
  async function requireSource(transactionDb: any, id: string, withSnapshot = false) {
    const rows = await transactionDb.select(withSnapshot ? { ...sourceColumns, document: documentColumn } : sourceColumns)
      .from(tables.sources).where(eq(tables.sources.id, id)).limit(1);
    const row = rows[0];
    if (!row) throw catalogRepositoryError("TH_MINI_APP_CATALOG_SOURCE_NOT_FOUND", "Catalog source was not found.", 404);
    const source = sourceFromRow(row);
    const snapshot = row.document == null ? undefined : snapshotFromRow({
      sourceId: source.id, document: row.document, fetchedAt: source.lastSuccessAt,
    });
    return { source, snapshot };
  }
  return {
    getRevision() {
      return readRevision(db, tables);
    },

    async listSources() {
      const rows = await db.select(sourceColumns).from(tables.sources);
      return rows.map((row: Record<string, unknown>) => sourceFromRow(row));
    },

    async getSource(id) {
      const rows = await db.select(sourceColumns).from(tables.sources).where(eq(tables.sources.id, id)).limit(1);
      return rows[0] ? sourceFromRow(rows[0]) : undefined;
    },

    async listSnapshots() {
      const rows = await db.select(snapshotColumns).from(tables.sources).where(isNotNull(documentColumn));
      return rows.map((row: Record<string, unknown>) => snapshotFromRow(row));
    },

    ensureOfficialSource(source) {
      return transaction(async (transactionDb: any) => {
        const currentRevision = await readRevision(transactionDb, tables);
        const rows = await transactionDb.select(sourceColumns).from(tables.sources).where(eq(tables.sources.id, source.id)).limit(1);
        if (rows[0]) {
          return { source: sourceFromRow(rows[0]), changed: false, revision: currentRevision };
        }
        await transactionDb.insert(tables.sources).values(sourceValues(source));
        const revision = await advanceRevision(transactionDb, tables);
        return { source, changed: true, revision };
      });
    },

    addSource(source, document) {
      return transaction(async (transactionDb: any) => {
        const duplicate = await transactionDb.select({ id: tables.sources.id }).from(tables.sources)
          .where(eq(tables.sources.url, source.url))
          .limit(1);
        if (duplicate[0]) {
          throw catalogRepositoryError("TH_MINI_APP_CATALOG_SOURCE_DUPLICATE", "A catalog source with this normalized URL already exists.", 409);
        }
        try {
          const stored = document ? { ...source, lastSuccessAt: source.lastSuccessAt ?? source.updatedAt } : source;
          await transactionDb.insert(tables.sources).values({ ...sourceValues(stored), document });
          const revision = await advanceRevision(transactionDb, tables);
          return { source: stored, changed: true, revision };
        } catch (error) {
          return normalizeUniqueError(error);
        }
      });
    },

    updateSourceEnabled(id, enabled, updatedAt) {
      return transaction(async (transactionDb: any) => {
        const { source } = await requireSource(transactionDb, id);
        const currentRevision = await readRevision(transactionDb, tables);
        if (source.kind === "official") {
          throw catalogRepositoryError("TH_MINI_APP_CATALOG_SOURCE_IMMUTABLE", "The official catalog source cannot be changed.", 403);
        }
        if (source.enabled === enabled) return { source, changed: false, revision: currentRevision };
        await transactionDb.update(tables.sources)
          .set({ enabled, updatedAt })
          .where(and(eq(tables.sources.id, id), eq(tables.sources.kind, "third-party")));
        const revision = await advanceRevision(transactionDb, tables);
        return { source: { ...source, enabled, updatedAt }, changed: true, revision };
      });
    },

    putSourceSnapshot(sourceId, document, fetchedAt) {
      return transaction(async (transactionDb: any) => {
        const { source, snapshot: previous } = await requireSource(transactionDb, sourceId, true);
        await transactionDb.update(tables.sources)
          .set({ document, status: "ready", lastAttemptAt: fetchedAt, lastSuccessAt: fetchedAt, lastError: null, updatedAt: fetchedAt })
          .where(eq(tables.sources.id, sourceId));
        const changed = !sameDocument(previous?.document, document) || source.status !== "ready";
        const revision = changed ? await advanceRevision(transactionDb, tables) : await readRevision(transactionDb, tables);
        return {
          source: { ...source, status: "ready", lastAttemptAt: fetchedAt, lastSuccessAt: fetchedAt, lastError: undefined, updatedAt: fetchedAt },
          changed,
          revision,
        };
      });
    },

    recordSourceRefreshFailure(sourceId, message, attemptedAt) {
      return transaction(async (transactionDb: any) => {
        const { source, snapshot } = await requireSource(transactionDb, sourceId, true);
        const status = snapshot?.document.entries.length ? "stale" : "error";
        const error = message.slice(0, 2_000);
        await transactionDb.update(tables.sources)
          .set({ status, lastAttemptAt: attemptedAt, lastError: error, updatedAt: attemptedAt })
          .where(eq(tables.sources.id, sourceId));
        const changed = source.status !== status || (source.lastError ?? undefined) !== error;
        const revision = changed ? await advanceRevision(transactionDb, tables) : await readRevision(transactionDb, tables);
        return {
          source: { ...source, status, lastAttemptAt: attemptedAt, lastError: error, updatedAt: attemptedAt },
          changed,
          revision,
        };
      });
    },

    removeSource(id): Promise<ControlPlaneThMiniAppCatalogDeleteResult> {
      return transaction(async (transactionDb: any) => {
        const { source } = await requireSource(transactionDb, id);
        if (source.kind === "official") {
          throw catalogRepositoryError("TH_MINI_APP_CATALOG_SOURCE_IMMUTABLE", "The official catalog source cannot be removed.", 403);
        }
        await transactionDb.delete(tables.sources).where(eq(tables.sources.id, id));
        const revision = await advanceRevision(transactionDb, tables);
        return { deleted: true, revision };
      });
    },
  } satisfies ControlPlaneThMiniAppCatalogRepository;
}

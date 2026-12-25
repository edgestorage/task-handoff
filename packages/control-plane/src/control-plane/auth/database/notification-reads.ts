import { and, eq, gt, inArray, lte } from "drizzle-orm";
import type { ControlPlaneDatabaseRepository, NotificationReadRepository, NotificationReadScope } from "../../persistence/database/repository.ts";
import type * as sqlite from "./schema-sqlite.ts";
import type * as postgres from "./schema-postgresql.ts";

type Tables = Pick<typeof sqlite | typeof postgres, "notificationReads" | "notificationReadCursors" | "notificationSparseReads">;

export function notificationReadRepository(
  db: any, tables: Tables, dialect: "sqlite" | "postgresql", transaction?: ControlPlaneDatabaseRepository["transaction"],
): NotificationReadRepository {
  const { notificationReads: legacy, notificationReadCursors: cursors, notificationSparseReads: sparse } = tables;
  const match = (table: Tables[keyof Tables], scope: NotificationReadScope) => and(
    eq(table.userId, scope.userId), eq(table.nodeId, scope.nodeId), eq(table.instanceId, scope.instanceId),
  );
  return {
    async hasLegacy(scope) {
      return (await db.select({ id: legacy.notificationId }).from(legacy).where(match(legacy, scope)).limit(1)).length > 0;
    },
    async sparseSources(nodeId) {
      return db.selectDistinct({ nodeId: sparse.nodeId, instanceId: sparse.instanceId }).from(sparse)
        .where(nodeId ? eq(sparse.nodeId, nodeId) : undefined);
    },
    async prune(source, expiredThrough) {
      if (!expiredThrough) return;
      if (transaction) return transaction(({ notificationReads }) => notificationReads.prune(source, expiredThrough));
      await db.delete(sparse).where(and(eq(sparse.nodeId, source.nodeId), eq(sparse.instanceId, source.instanceId),
        lte(sparse.revision, expiredThrough)));
    },
    async resolve(scope, input) {
      if (transaction) return transaction(({ notificationReads }) => notificationReads.resolve(scope, input));
      const { expiredThrough, mark } = input;
      if (mark || input.legacy) {
        await db.insert(cursors).values({ ...scope, throughRevision: 0 }).onConflictDoNothing();
      }
      const query = db.select().from(cursors).where(match(cursors, scope));
      const [cursor] = await (dialect === "postgresql" ? query.for("update") : query);
      if (!cursor) return { through: expiredThrough, sparse: new Set<number>(), readRevision: expiredThrough, changed: false };
      const previous = Number(cursor.throughRevision);
      let through = Math.max(previous, expiredThrough);
      const added = new Set<number>();
      if (input.legacy) {
        const ids = [...input.legacy.keys()];
        for (let offset = 0; offset < ids.length; offset += 500) {
          const rows = await db.select().from(legacy).where(and(match(legacy, scope), inArray(legacy.notificationId, ids.slice(offset, offset + 500))));
          for (const row of rows) {
            const revision = input.legacy.get(row.notificationId)!;
            if (revision > through) added.add(revision);
          }
        }
        await db.delete(legacy).where(match(legacy, scope));
      }
      const scopeFilter = match(sparse, scope);
      // The first position above a compacted cursor is unread. Skip the covered range unless a new floor can close that gap.
      const fastForward = mark?.all && through === previous && !input.legacy;
      const lower = fastForward ? Math.max(through, mark.revision) : through;
      const rows = await db.select({ revision: sparse.revision }).from(sparse).where(and(scopeFilter, gt(sparse.revision, lower)));
      const reads = new Set<number>(rows.map((row: { revision: number }) => row.revision));
      for (const revision of added) reads.add(revision);
      while (reads.delete(through + 1)) through++;
      const changed = Boolean(mark && mark.revision > through && (mark.all || !reads.has(mark.revision)));
      if (mark && changed) {
        if (mark.all) {
          through = mark.revision;
          if (!fastForward) for (const revision of reads) if (revision <= through) reads.delete(revision);
        } else {
          added.add(mark.revision);
          reads.add(mark.revision);
        }
        while (reads.delete(through + 1)) through++;
      }
      if (through > previous) {
        await db.update(cursors).set({ throughRevision: through }).where(match(cursors, scope));
        await db.delete(sparse).where(and(scopeFilter, lte(sparse.revision, through)));
      }
      const inserts = [...added].filter((revision) => revision > through).map((revision) => ({ ...scope, revision }));
      for (let offset = 0; offset < inserts.length; offset += 100) {
        await db.insert(sparse).values(inserts.slice(offset, offset + 100)).onConflictDoNothing();
      }
      return { through, sparse: reads, readRevision: through + reads.size, changed };
    },
  };
}

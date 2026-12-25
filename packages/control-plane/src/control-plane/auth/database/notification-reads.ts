import { and, count, eq, inArray, sql } from "drizzle-orm";
import type { NotificationReadRepository } from "../../persistence/database/repository.ts";
import type * as sqlite from "./schema-sqlite.ts";
import type * as postgres from "./schema-postgresql.ts";

type ReadTable = typeof sqlite.notificationReads | typeof postgres.notificationReads;

export function notificationReadRepository(
  db: any, table: ReadTable, dialect: "sqlite" | "postgresql",
  mutate: <Result>(operation: () => Promise<Result>) => Promise<Result> = (operation) => operation(),
): NotificationReadRepository {
  const insertMany: NotificationReadRepository["insertMany"] = (scope, notificationIds) => mutate(async () => {
    if (!notificationIds.length) return [];
    const inserted: { notificationId: string }[] = await db.insert(table)
      .values(notificationIds.map((notificationId) => ({ ...scope, notificationId })))
      .onConflictDoNothing().returning({ notificationId: table.notificationId });
    return inserted.map(({ notificationId }) => notificationId);
  });
  return {
    async snapshot(scope, ids) {
      const matches = inArray(table.notificationId, [...ids]);
      const selected = dialect === "sqlite"
        ? sql`json_group_array(${table.notificationId}) FILTER (WHERE ${matches})`
        : sql`json_agg(${table.notificationId}) FILTER (WHERE ${matches})`;
      const [row] = await db.select({ revision: count(), selected }).from(table).where(and(
        eq(table.userId, scope.userId), eq(table.nodeId, scope.nodeId), eq(table.instanceId, scope.instanceId),
      ));
      const values = typeof row.selected === "string" ? JSON.parse(row.selected) : row.selected;
      return { readRevision: row.revision, readIds: new Set<string>(values ?? []) };
    },
    insertMany,
    async insert(scope, notificationId) {
      return (await insertMany(scope, [notificationId])).length === 1;
    },
  };
}

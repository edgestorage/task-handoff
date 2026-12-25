import { and, eq, gt, lt, sql } from "drizzle-orm";
import type * as sqlite from "./schema-sqlite.ts";
import type * as postgres from "./schema-postgresql.ts";

type Tables = Pick<typeof sqlite | typeof postgres, "notificationGrants" | "notificationRevisions" | "notificationOutbox" | "activityGrants">;
export type ActivityDevice = typeof sqlite.activityGrants.$inferSelect;
export type PushDevice = typeof sqlite.notificationGrants.$inferSelect;
export type PushTask = typeof sqlite.notificationOutbox.$inferSelect;
export type NotificationPushRepository = ReturnType<typeof notificationPushRepository>;

export function notificationPushRepository(db: any, tables: Tables,
  mutate: <Result>(operation: () => Promise<Result>) => Promise<Result> = (operation) => operation()) {
  const { notificationGrants: devices, notificationRevisions: versions, notificationOutbox: jobs } = tables;
  const activities = tables.activityGrants;
  const job = (revision: number, id: string) => and(eq(jobs.grantRevision, revision), eq(jobs.notificationId, id));
  return {
    async activities(): Promise<ActivityDevice[]> { return db.select().from(activities); },
    saveActivity: (row: ActivityDevice) => mutate(async () => Boolean((await db.insert(activities).values(row)
      .onConflictDoUpdate({ target: activities.installationId, set: row, setWhere: lt(activities.revision, row.revision) }).returning()).length)),
    removeActivity: (revision: number) => mutate(async () => { await db.delete(activities).where(eq(activities.revision, revision)); }),
    nextRevision: () => mutate(async (): Promise<number> => {
      const [row] = await db.insert(versions).values({ name: "grant", revision: 1 }).onConflictDoUpdate({
        target: versions.name, set: { revision: sql`${versions.revision} + 1` },
      }).returning();
      return row.revision;
    }),
    async cursor(name: string): Promise<number | undefined> {
      const [row] = await db.select().from(versions).where(eq(versions.name, name));
      return row?.revision;
    },
    advance: (name: string, revision: number) => mutate(async () => {
      await db.insert(versions).values({ name, revision }).onConflictDoUpdate({
        target: versions.name, set: { revision }, setWhere: lt(versions.revision, revision),
      });
    }),
    async devices(): Promise<PushDevice[]> { return db.select().from(devices); },
    async lookup(revision: number): Promise<PushDevice | undefined> {
      return (await db.select().from(devices).where(eq(devices.revision, revision)))[0];
    },
    insert: (row: PushDevice) => mutate(async () => { await db.insert(devices).values(row); }),
    remove: (revision: number) => mutate(async () => { await db.delete(devices).where(eq(devices.revision, revision)); }),
    sequence: (revision: number, sequence: number) => mutate(async () => Boolean((await db.update(devices).set({ sequence })
      .where(and(eq(devices.revision, revision), lt(devices.sequence, sequence))).returning()).length)),
    enqueue: (tasks: PushTask[]) => mutate(async () => {
      if (tasks.length) await db.insert(jobs).values(tasks).onConflictDoNothing();
    }),
    async first(): Promise<PushTask | undefined> { return (await db.select().from(jobs).orderBy(jobs.dueAt).limit(1))[0]; },
    async pending(revision: number, id: string): Promise<boolean> {
      return Boolean((await db.select().from(jobs).where(job(revision, id)))[0]);
    },
    finish: (revision: number, id: string) => mutate(async () => Boolean((await db.delete(jobs).where(job(revision, id)).returning()).length)),
    suppress: (revision: number, id: string, now: string) => mutate(async () => Boolean((await db.delete(jobs)
      .where(and(job(revision, id), eq(jobs.attempts, 0), gt(jobs.dueAt, now))).returning()).length)),
    retry: (task: PushTask, dueAt: string) => mutate(async () => {
      await db.update(jobs).set({ dueAt, attempts: task.attempts + 1 }).where(job(task.grantRevision, task.notificationId));
    }),
    release: (revision: number, dueAt: string) => mutate(async () => {
      await db.update(jobs).set({ dueAt }).where(and(eq(jobs.grantRevision, revision), eq(jobs.attempts, 0), gt(jobs.dueAt, dueAt)));
    }),
    cancelNode: (nodeId: string) => mutate(async () => { await db.delete(jobs).where(eq(jobs.nodeId, nodeId)); }),
  };
}

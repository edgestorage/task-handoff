import { isDeepStrictEqual } from "node:util";
import { asc, eq, gt, sql } from "drizzle-orm";
import {
  SessionTriggerMemberDirectorySnapshotSchema,
  type SessionTriggerMember,
  type SessionTriggerMemberDirectorySnapshot,
  type TriggerTemplate,
} from "@task-handoff/protocol/triggers";
import type {
  ControlPlaneTriggerCatalogDeleteResult,
  ControlPlaneTriggerCatalogRepository,
  ControlPlaneTriggerCatalogSyncResult,
  ControlPlaneTriggerCatalogTemplateChangeResult,
  ControlPlaneTriggerPresenceChange,
} from "../../persistence/database/repository.ts";
import {
  TriggerCatalogChangeRecordSchema,
  TriggerSessionPresenceRecordSchema,
  TriggerTemplateSnapshotRecordSchema,
  TriggerTemplateMemberRecordSchema,
  type TriggerCatalogChangeAction,
  type TriggerCatalogChangeKind,
  type TriggerCatalogChangeRecord,
  type TriggerSessionPresenceRecord,
  type TriggerTemplateSnapshotRecord,
  type TriggerTemplateMemberRecord,
} from "../../persistence/database/trigger-catalog-records.ts";

type TriggerCatalogTables = {
  members: any;
  presence: any;
  snapshots: any;
  instanceRevisions: any;
  revisions: any;
  changes: any;
};

type ChangeDraft = {
  kind: TriggerCatalogChangeKind;
  action: TriggerCatalogChangeAction;
  templateId?: string;
  instanceId: string;
  sessionId: string;
  sessionTriggerId?: string;
};

const CATALOG_REVISION_SCOPE = "catalog";

export function createTriggerCatalogRepository(
  db: any,
  tables: TriggerCatalogTables,
): ControlPlaneTriggerCatalogRepository {
  return {
    async getRevision() {
      return readRevision(db, tables);
    },

    async listTemplateMembers() {
      const rows = await db.select().from(tables.members).orderBy(
        asc(tables.members.templateId),
        asc(tables.members.instanceId),
        asc(tables.members.sessionId),
        asc(tables.members.sessionTriggerId),
      );
      return rows.map((row: Record<string, unknown>) => TriggerTemplateMemberRecordSchema.parse(row));
    },

    async listPresence() {
      const rows = await db.select().from(tables.presence).orderBy(
        asc(tables.presence.instanceId),
        asc(tables.presence.sessionId),
      );
      return rows.map((row: Record<string, unknown>) => TriggerSessionPresenceRecordSchema.parse(row));
    },

    async listTemplateSnapshots() {
      const rows = await db.select().from(tables.snapshots).orderBy(asc(tables.snapshots.templateId));
      return rows.map((row: Record<string, unknown>) => TriggerTemplateSnapshotRecordSchema.parse(row));
    },

    async listChangesSince(revision) {
      const rows = await db.select().from(tables.changes)
        .where(gt(tables.changes.revision, revision))
        .orderBy(asc(tables.changes.revision), asc(tables.changes.sequence));
      return rows.map((row: Record<string, unknown>) => TriggerCatalogChangeRecordSchema.parse({
        ...row,
        templateId: row.templateId ?? undefined,
        sessionTriggerId: row.sessionTriggerId ?? undefined,
      }));
    },

    recordTemplateChange(templateId) {
      return db.transaction((transaction: any) => recordTemplateChange(transaction, tables, templateId));
    },

    async putTemplateSnapshot(template: TriggerTemplate) {
      const timestamp = new Date().toISOString();
      const record = TriggerTemplateSnapshotRecordSchema.parse({
        templateId: template.templateId,
        template,
        updatedAt: timestamp,
      });
      await db.insert(tables.snapshots)
        .values(record)
        .onConflictDoUpdate({
          target: tables.snapshots.templateId,
          set: { template: record.template, updatedAt: record.updatedAt },
        });
      return record;
    },

    syncInstanceSnapshot(instanceId, snapshot) {
      return db.transaction((transaction: any) => syncInstanceSnapshot(transaction, tables, instanceId, snapshot));
    },

    syncInstancePresence(instanceId, change, instanceRevision) {
      return db.transaction((transaction: any) => syncInstancePresence(transaction, tables, instanceId, change, instanceRevision));
    },

    deleteInstance(instanceId) {
      return db.transaction((transaction: any) => deleteInstanceCatalog(transaction, tables, instanceId));
    },
  };
}

async function recordTemplateChange(
  db: any,
  tables: TriggerCatalogTables,
  templateId: string,
): Promise<ControlPlaneTriggerCatalogTemplateChangeResult> {
  const currentRevision = await readRevision(db, tables);
  const memberRows = await db.select().from(tables.members).where(eq(tables.members.templateId, templateId));
  if (!memberRows.length) return { changed: false, revision: currentRevision };

  const timestamp = new Date().toISOString();
  const revision = await advanceRevision(db, tables);
  await appendChanges(db, tables, revision, timestamp, memberRows.map((row: Record<string, unknown>) => {
    const member = TriggerTemplateMemberRecordSchema.parse(row);
    return {
      kind: "template",
      action: "upsert",
      templateId,
      instanceId: member.instanceId,
      sessionId: member.sessionId,
      sessionTriggerId: member.sessionTriggerId,
    } satisfies ChangeDraft;
  }));
  return { changed: true, revision };
}

async function syncInstanceSnapshot(
  db: any,
  tables: TriggerCatalogTables,
  instanceId: string,
  input: SessionTriggerMemberDirectorySnapshot,
): Promise<ControlPlaneTriggerCatalogSyncResult> {
  const snapshot = normalizeSnapshot(instanceId, input);
  const currentRevision = await readRevision(db, tables);
  const instanceRevisionRows = await db.select().from(tables.instanceRevisions)
    .where(eq(tables.instanceRevisions.instanceId, instanceId))
    .limit(1);
  const previousInstanceRevision = (instanceRevisionRows[0] as { revision?: number } | undefined)?.revision;
  if (previousInstanceRevision !== undefined && snapshot.revision <= previousInstanceRevision) {
    return { applied: false, revision: currentRevision };
  }

  const existingMemberRows = await db.select().from(tables.members).where(eq(tables.members.instanceId, instanceId));
  const existingMembers = new Map<string, TriggerTemplateMemberRecord>(existingMemberRows.map((row: Record<string, unknown>) => {
    const record = TriggerTemplateMemberRecordSchema.parse(row);
    return [memberKey(record), record] as const;
  }));

  const timestamp = new Date().toISOString();
  const nextMembers = new Map<string, TriggerTemplateMemberRecord>();
  for (const member of snapshot.members) {
    if (!member.templateId) continue;
    const key = memberKey(member);
    const existing = existingMembers.get(key);
    nextMembers.set(key, TriggerTemplateMemberRecordSchema.parse({
      instanceId,
      sessionId: member.sessionId,
      sessionTriggerId: member.sessionTriggerId,
      templateId: member.templateId,
      definitionHash: member.definitionHash,
      state: member.state,
      lifecycle: "template",
      target: member.target,
      instanceRevision: snapshot.revision,
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    }));
  }

  const changeDrafts = diffMembers(existingMembers, nextMembers);

  await db.delete(tables.members).where(eq(tables.members.instanceId, instanceId));
  if (nextMembers.size > 0) await db.insert(tables.members).values([...nextMembers.values()]);
  await db.insert(tables.instanceRevisions).values({
    instanceId,
    revision: snapshot.revision,
    updatedAt: timestamp,
  }).onConflictDoUpdate({
    target: tables.instanceRevisions.instanceId,
    set: { revision: snapshot.revision, updatedAt: timestamp },
  });

  if (changeDrafts.length === 0) {
    return { applied: true, revision: currentRevision };
  }
  const revision = await advanceRevision(db, tables);
  await appendChanges(db, tables, revision, timestamp, changeDrafts);
  return { applied: true, revision };
}

async function syncInstancePresence(
  db: any,
  tables: TriggerCatalogTables,
  instanceId: string,
  change: ControlPlaneTriggerPresenceChange,
  instanceRevision: number,
): Promise<ControlPlaneTriggerCatalogSyncResult> {
  const currentRevision = await readRevision(db, tables);
  const nextInstanceRevision = Number.isInteger(instanceRevision) && instanceRevision >= 0 ? instanceRevision : 0;
  const existingPresenceRows = await db.select().from(tables.presence).where(eq(tables.presence.instanceId, instanceId));
  const existingPresence = new Map<string, TriggerSessionPresenceRecord>(existingPresenceRows.map((row: Record<string, unknown>) => {
    const record = TriggerSessionPresenceRecordSchema.parse(row);
    return [sessionKey(record), record] as const;
  }));
  const timestamp = new Date().toISOString();
  const nextPresence = new Map<string, TriggerSessionPresenceRecord>();

  if (change.kind === "directory") {
    for (const sessionId of normalizeActiveSessionIds(change.activeSessionIds)) {
      const key = `${instanceId}\u0000${sessionId}`;
      const existing = existingPresence.get(key);
      const rowRevision = Math.max(existing?.instanceRevision ?? 0, nextInstanceRevision);
      const unchanged = existing?.active === true && existing.instanceRevision === rowRevision;
      nextPresence.set(key, TriggerSessionPresenceRecordSchema.parse({
        instanceId,
        sessionId,
        active: true,
        instanceRevision: rowRevision,
        updatedAt: unchanged ? existing.updatedAt : timestamp,
      }));
    }
  } else {
    const sessionId = normalizeSessionId(change.sessionId);
    if (sessionId) {
      for (const [key, presence] of existingPresence) {
        if (key === `${instanceId}\u0000${sessionId}`) continue;
        const rowRevision = Math.max(presence.instanceRevision, nextInstanceRevision);
        const unchanged = presence.instanceRevision === rowRevision;
        nextPresence.set(key, TriggerSessionPresenceRecordSchema.parse({
          ...presence,
          instanceRevision: rowRevision,
          updatedAt: unchanged ? presence.updatedAt : timestamp,
        }));
      }
      if (change.active) {
        const key = `${instanceId}\u0000${sessionId}`;
        const existing = existingPresence.get(key);
        const rowRevision = Math.max(existing?.instanceRevision ?? 0, nextInstanceRevision);
        const unchanged = existing?.active === true && existing.instanceRevision === rowRevision;
        nextPresence.set(key, TriggerSessionPresenceRecordSchema.parse({
          instanceId,
          sessionId,
          active: true,
          instanceRevision: rowRevision,
          updatedAt: unchanged ? existing.updatedAt : timestamp,
        }));
      }
    } else {
      for (const [key, presence] of existingPresence) nextPresence.set(key, presence);
    }
  }

  const changeDrafts = diffPresence(existingPresence, nextPresence);
  const rowsChanged = changeDrafts.length > 0 || [...nextPresence].some(([key, presence]) => {
    const existing = existingPresence.get(key);
    return !existing || existing.instanceRevision !== presence.instanceRevision || existing.updatedAt !== presence.updatedAt;
  }) || existingPresence.size !== nextPresence.size;
  if (rowsChanged) {
    await db.delete(tables.presence).where(eq(tables.presence.instanceId, instanceId));
    if (nextPresence.size > 0) await db.insert(tables.presence).values([...nextPresence.values()]);
  }

  if (changeDrafts.length === 0) return { applied: true, revision: currentRevision };
  const revision = await advanceRevision(db, tables);
  await appendChanges(db, tables, revision, timestamp, changeDrafts);
  return { applied: true, revision };
}

async function deleteInstanceCatalog(
  db: any,
  tables: TriggerCatalogTables,
  instanceId: string,
): Promise<ControlPlaneTriggerCatalogDeleteResult> {
  const currentRevision = await readRevision(db, tables);
  const instanceRevisionRows = await db.select({ instanceId: tables.instanceRevisions.instanceId })
    .from(tables.instanceRevisions)
    .where(eq(tables.instanceRevisions.instanceId, instanceId))
    .limit(1);
  const memberRows = await db.select().from(tables.members).where(eq(tables.members.instanceId, instanceId));
  const presenceRows = await db.select().from(tables.presence).where(eq(tables.presence.instanceId, instanceId));
  if (!instanceRevisionRows.length && !memberRows.length && !presenceRows.length) {
    return { deleted: false, revision: currentRevision };
  }

  const timestamp = new Date().toISOString();
  const changeDrafts: ChangeDraft[] = [];
  for (const row of memberRows) {
    const member = TriggerTemplateMemberRecordSchema.parse(row);
    changeDrafts.push({
      kind: "template",
      action: "remove",
      templateId: member.templateId,
      instanceId,
      sessionId: member.sessionId,
      sessionTriggerId: member.sessionTriggerId,
    });
  }
  for (const row of presenceRows) {
    const presence = TriggerSessionPresenceRecordSchema.parse(row);
    changeDrafts.push({
      kind: "presence",
      action: "remove",
      instanceId,
      sessionId: presence.sessionId,
    });
  }

  await db.delete(tables.members).where(eq(tables.members.instanceId, instanceId));
  await db.delete(tables.presence).where(eq(tables.presence.instanceId, instanceId));
  await db.delete(tables.instanceRevisions).where(eq(tables.instanceRevisions.instanceId, instanceId));
  if (changeDrafts.length === 0) {
    return { deleted: true, revision: currentRevision };
  }
  const revision = await advanceRevision(db, tables);
  await appendChanges(db, tables, revision, timestamp, changeDrafts);
  return { deleted: true, revision };
}

function normalizeSnapshot(instanceId: string, input: SessionTriggerMemberDirectorySnapshot) {
  const snapshot = SessionTriggerMemberDirectorySnapshotSchema.parse(input);
  const seen = new Set<string>();
  for (const member of snapshot.members) {
    const key = memberKey(member);
    if (seen.has(key)) {
      throw Object.assign(new Error(`Trigger ${member.sessionTriggerId} is duplicated in the catalog snapshot for ${instanceId}.`), {
        code: "TRIGGER_MEMBER_DUPLICATE",
        statusCode: 409,
      });
    }
    seen.add(key);
  }
  return snapshot;
}

function diffMembers(
  previous: Map<string, TriggerTemplateMemberRecord>,
  next: Map<string, TriggerTemplateMemberRecord>,
): ChangeDraft[] {
  const changes: ChangeDraft[] = [];
  for (const [key, member] of previous) {
    const replacement = next.get(key);
    if (!replacement || replacement.templateId !== member.templateId) {
      changes.push(memberChange("remove", member));
    }
  }
  for (const [key, member] of next) {
    const existing = previous.get(key);
    if (!existing || existing.templateId !== member.templateId || !sameMemberDefinition(existing, member)) {
      changes.push(memberChange("upsert", member));
    }
  }
  return changes;
}

function diffPresence(
  previous: Map<string, TriggerSessionPresenceRecord>,
  next: Map<string, TriggerSessionPresenceRecord>,
): ChangeDraft[] {
  const changes: ChangeDraft[] = [];
  for (const [key, presence] of previous) {
    if (!next.has(key)) {
      changes.push({
        kind: "presence",
        action: "remove",
        instanceId: presence.instanceId,
        sessionId: presence.sessionId,
      });
    }
  }
  for (const [key, presence] of next) {
    const existing = previous.get(key);
    if (!existing || existing.active !== presence.active) {
      changes.push({
        kind: "presence",
        action: "upsert",
        instanceId: presence.instanceId,
        sessionId: presence.sessionId,
      });
    }
  }
  return changes;
}

function memberChange(action: TriggerCatalogChangeAction, member: TriggerTemplateMemberRecord): ChangeDraft {
  return {
    kind: "template",
    action,
    templateId: member.templateId,
    instanceId: member.instanceId,
    sessionId: member.sessionId,
    sessionTriggerId: member.sessionTriggerId,
  };
}

function sameMemberDefinition(left: TriggerTemplateMemberRecord, right: TriggerTemplateMemberRecord) {
  return left.templateId === right.templateId
    && left.definitionHash === right.definitionHash
    && left.state === right.state
    && left.lifecycle === right.lifecycle
    && isDeepStrictEqual(left.target, right.target);
}

async function readRevision(db: any, tables: TriggerCatalogTables) {
  const rows = await db.select({ revision: tables.revisions.revision }).from(tables.revisions)
    .where(eq(tables.revisions.scope, CATALOG_REVISION_SCOPE))
    .limit(1);
  return Number(rows[0]?.revision ?? 0);
}

async function advanceRevision(db: any, tables: TriggerCatalogTables) {
  const rows = await db.insert(tables.revisions)
    .values({ scope: CATALOG_REVISION_SCOPE, revision: 1 })
    .onConflictDoUpdate({
      target: tables.revisions.scope,
      set: { revision: sql`${tables.revisions.revision} + 1` },
    })
    .returning({ revision: tables.revisions.revision });
  return Number(rows[0]?.revision ?? 1);
}

async function appendChanges(
  db: any,
  tables: TriggerCatalogTables,
  revision: number,
  createdAt: string,
  drafts: ChangeDraft[],
) {
  const records: TriggerCatalogChangeRecord[] = drafts.map((draft, index) => TriggerCatalogChangeRecordSchema.parse({
    ...draft,
    revision,
    sequence: index,
    createdAt,
  }));
  await db.insert(tables.changes).values(records);
}

function memberKey(member: Pick<SessionTriggerMember, "sessionId" | "sessionTriggerId">) {
  return `${member.sessionId}\u0000${member.sessionTriggerId}`;
}

function sessionKey(record: Pick<TriggerSessionPresenceRecord, "instanceId" | "sessionId">) {
  return `${record.instanceId}\u0000${record.sessionId}`;
}

function normalizeActiveSessionIds(activeSessionIds: readonly string[]) {
  return [...new Set(activeSessionIds
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter((value) => value.length > 0 && value.length <= 160))].sort();
}

function normalizeSessionId(sessionId: string) {
  if (typeof sessionId !== "string") return undefined;
  const normalized = sessionId.trim();
  return normalized.length > 0 && normalized.length <= 160 ? normalized : undefined;
}

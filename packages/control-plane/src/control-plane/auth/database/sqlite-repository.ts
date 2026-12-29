import { DesktopTurnRecordSchema } from "../../remote-desktop/turn-record.ts";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-sqlite";
import type { z } from "zod";
import { sqliteMigrations } from "./migrations/index.ts";
import { ControlPlaneMigrationLedgerRecordSchema } from "../../persistence/database/migrations.ts";
import {
  cloudDevicePinRowForDatabase,
  cloudDeviceTrustRequestRowForDatabase,
  databaseStartupError,
  p0RecordSchemas,
  recordFromDatabase,
  rowForDatabase,
  type ControlPlaneApprovalCollection,
  type CloudDeviceAccessContext,
  type ControlPlaneCloudDeviceTrustRepository,
  type ControlPlaneGrantCollection,
  type ControlPlaneGitAssignmentCollection,
  type ControlPlaneGitAuditCollection,
  type ControlPlaneGitProvisioningCollection,
  type ControlPlaneIdentityCollection,
  type ControlPlaneModelPendingNodeEditCollection,
  type InsertableCollection,
  type ControlPlaneSessionCollection,
  type ControlPlaneThctlInstanceApprovalCollection,
  type ControlPlaneUserRepository,
  type ControlPlaneUserStoreMetadata,
  userRecordSchemas,
} from "./repository.ts";
import {
  CloudDevicePinRecordSchema,
  CloudDeviceTrustAuditRecordSchema,
  CloudDeviceTrustRequestRecordSchema,
  parseStoredCloudDevicePinRecord,
  parseStoredCloudDeviceTrustAuditRecord,
  parseStoredCloudDeviceTrustRequestRecord,
} from "./cloud-device-trust-records.ts";
import { ThctlInstanceApprovalRecordSchema } from "../../instances/thctl-instance-approval-record.ts";
import { createTriggerCatalogRepository } from "./trigger-catalog-repository.ts";
import { notificationReadRepository } from "./notification-reads.ts";
import { notificationPushRepository } from "./notification-push.ts";
import { createThMiniAppCatalogRepository } from "./th-mini-app-catalog-repository.ts";
import {
  ControlPlaneTriggerTemplateRecordSchema,
  normalizeTriggerTemplateRecord,
} from "../../persistence/database/trigger-template-records.ts";
import type { ExternalIdentityApprovalRecord, UserAccessGrantRecord } from "../user-records.ts";
import * as schema from "./schema-sqlite.ts";

class MutationQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation, operation);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}

function migrate(client: DatabaseSync) {
  client.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  client.exec(`CREATE TABLE IF NOT EXISTS cp_migration_ledger (
    id TEXT PRIMARY KEY NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL, details TEXT NOT NULL
  )`);
  client.exec("BEGIN IMMEDIATE");
  try {
    const find = client.prepare("SELECT checksum FROM cp_migration_ledger WHERE id = ?");
    const insert = client.prepare("INSERT INTO cp_migration_ledger (id, checksum, applied_at, details) VALUES (?, ?, ?, ?)");
    for (const migration of sqliteMigrations) {
      const current = find.get(migration.id) as { checksum: string } | undefined;
      if (current) {
        if (current.checksum !== migration.checksum) throw new Error(`Migration checksum mismatch for ${migration.id}.`);
        continue;
      }
      client.exec(migration.sql);
      insert.run(migration.id, migration.checksum, new Date().toISOString(), JSON.stringify({ dialect: "sqlite" }));
    }
    client.exec("COMMIT");
  } catch (error) {
    client.exec("ROLLBACK");
    throw error;
  }
}

function collection<T extends { id: string }>(
  db: any,
  table: any,
  recordSchema: z.ZodType<T>,
  mutate: <R>(operation: () => Promise<R>) => Promise<R>,
): InsertableCollection<T> {
  return {
    insert(input) {
      return mutate(async () => {
        const values = rowForDatabase(recordSchema.parse(input) as Record<string, unknown>);
        const result = await db.insert(table).values(values).onConflictDoNothing();
        return Number(result.changes) > 0;
      });
    },
    async list() {
      const rows = await db.select().from(table).orderBy(asc(table.id));
      return rows.map((row: Record<string, unknown>) => recordFromDatabase(recordSchema, row));
    },
    async get(id) {
      const rows = await db.select().from(table).where(eq(table.id, id)).limit(1);
      return rows[0] ? recordFromDatabase(recordSchema, rows[0] as Record<string, unknown>) : undefined;
    },
    async put(input) {
      return mutate(async () => {
        const record = recordSchema.parse(input);
        const values = rowForDatabase(record as Record<string, unknown>);
        const set = Object.fromEntries(Object.entries(values).filter(([key]) => key !== "id"));
        await db.insert(table).values(values as any).onConflictDoUpdate({ target: table.id, set: set as any });
        return recordFromDatabase(recordSchema, values);
      });
    },
    async delete(id) {
      return mutate(async () => {
        const result = await db.delete(table).where(eq(table.id, id));
        return Number(result.changes) > 0;
      });
    },
  };
}

function triggerTemplateCollection(db: any, mutate: <R>(operation: () => Promise<R>) => Promise<R>) {
  const table = schema.triggerTemplates;
  const parse = (row: Record<string, unknown>) => normalizeTriggerTemplateRecord(
    recordFromDatabase(ControlPlaneTriggerTemplateRecordSchema, { ...row, templateId: row.id }),
  );
  return {
    async list() {
      const rows = await db.select().from(table).orderBy(asc(table.id));
      return rows.map(parse);
    },
    async get(id: string) {
      const rows = await db.select().from(table).where(eq(table.id, id)).limit(1);
      return rows[0] ? parse(rows[0]) : undefined;
    },
    async put(input: unknown) {
      return mutate(async () => {
        const record = normalizeTriggerTemplateRecord(ControlPlaneTriggerTemplateRecordSchema.parse(input));
        const values = {
          id: record.id,
          configHash: record.configHash,
          name: record.name,
          description: record.description ?? null,
          source: record.source,
          action: record.action,
          policy: record.policy,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
        };
        await db.insert(table).values(values).onConflictDoUpdate({
          target: table.id,
          set: {
            configHash: values.configHash,
            name: values.name,
            description: values.description,
            source: values.source,
            action: values.action,
            policy: values.policy,
            updatedAt: values.updatedAt,
          },
        });
        return record;
      });
    },
    async delete(id: string) {
      return mutate(async () => {
        const result = await db.delete(table).where(eq(table.id, id));
        return Number(result.changes) > 0;
      });
    },
  };
}

function modelPendingNodeEditCollection(db: any, mutate: <R>(operation: () => Promise<R>) => Promise<R>): ControlPlaneModelPendingNodeEditCollection {
  const table = schema.modelPendingNodeEdits;
  const identity = (modelId: string, nodeId: string) => and(eq(table.modelId, modelId), eq(table.nodeId, nodeId));
  const parse = (row: Record<string, unknown>) => recordFromDatabase(p0RecordSchemas.modelPendingNodeEdits, row);
  return {
    async list() {
      const rows = await db.select().from(table).orderBy(asc(table.id));
      return rows.map((row: Record<string, unknown>) => parse(row));
    },
    async get(modelId, nodeId) {
      const rows = await db.select().from(table).where(identity(modelId, nodeId)).limit(1);
      return rows[0] ? parse(rows[0]) : undefined;
    },
    put(input) {
      return mutate(async () => {
        const record = p0RecordSchemas.modelPendingNodeEdits.parse(input);
        const values = rowForDatabase(record as Record<string, unknown>);
        const set = Object.fromEntries(Object.entries(values).filter(([key]) => key !== "id"));
        await db.insert(table).values(values as any).onConflictDoUpdate({ target: [table.modelId, table.nodeId], set: set as any });
        return parse(values);
      });
    },
    delete(modelId, nodeId) {
      return mutate(async () => {
        const result = await db.delete(table).where(identity(modelId, nodeId));
        return Number(result.changes) > 0;
      });
    },
    deleteIfCiphertext(modelId, nodeId, patchCiphertext) {
      return mutate(async () => {
        const result = await db.delete(table).where(and(identity(modelId, nodeId), eq(table.patchCiphertext, patchCiphertext)));
        return Number(result.changes) > 0;
      });
    },
    deleteForNode(nodeId) {
      return mutate(async () => {
        const result = await db.delete(table).where(eq(table.nodeId, nodeId));
        return Number(result.changes);
      });
    },
  };
}

function identityCollection(db: any, mutate: <R>(operation: () => Promise<R>) => Promise<R>): ControlPlaneIdentityCollection {
  const base = collection(db, schema.identities, userRecordSchemas.identities, mutate);
  const first = async (condition: unknown) => {
    const rows = await db.select().from(schema.identities).where(condition).limit(1);
    return rows[0] ? recordFromDatabase(userRecordSchemas.identities, rows[0]) : undefined;
  };
  return {
    ...base,
    findByLoginName: (loginName) => first(eq(schema.identities.normalizedLoginName, loginName)),
    findByProviderSubject: (providerId, subject) => first(and(eq(schema.identities.providerId, providerId), eq(schema.identities.subject, subject))),
    async listByUser(userId) {
      const rows = await db.select().from(schema.identities).where(eq(schema.identities.userId, userId));
      return rows.map((row: Record<string, unknown>) => recordFromDatabase(userRecordSchemas.identities, row));
    },
    async existsForProvider(providerId) {
      const rows = await db.select({ id: schema.identities.id }).from(schema.identities).where(eq(schema.identities.providerId, providerId)).limit(1);
      return rows.length > 0;
    },
  };
}

function grantsFromRows(rows: Array<{ grant: Record<string, unknown>; roleId: string }>): UserAccessGrantRecord[] {
  const grouped = new Map<string, { grant: Record<string, unknown>; roleIds: string[] }>();
  for (const row of rows) {
    const userId = row.grant.userId as string;
    const current = grouped.get(userId) || { grant: row.grant, roleIds: [] };
    current.roleIds.push(row.roleId);
    grouped.set(userId, current);
  }
  return [...grouped.values()].map(({ grant, roleIds }) => userRecordSchemas.grants.parse({ ...grant, roleIds: roleIds.sort() }));
}

function grantCollection(
  db: any,
  atomic: <T>(operation: (repository: ControlPlaneUserRepository) => Promise<T>) => Promise<T>,
  mutate: <R>(operation: () => Promise<R>) => Promise<R>,
  inTransaction: boolean,
): ControlPlaneGrantCollection {
  const query = (userIds?: string[]) => {
    const statement = db.select({ grant: schema.grants, roleId: schema.userRoles.roleId }).from(schema.grants)
      .innerJoin(schema.userRoles, eq(schema.grants.userId, schema.userRoles.userId));
    return userIds ? statement.where(inArray(schema.grants.userId, userIds)) : statement;
  };
  const putInDatabase = async (input: UserAccessGrantRecord) => {
    const record = userRecordSchemas.grants.parse(input);
    const { roleIds, ...stored } = record;
    await db.insert(schema.grants).values(stored).onConflictDoUpdate({
      target: schema.grants.userId,
      set: Object.fromEntries(Object.entries(stored).filter(([key]) => key !== "userId")),
    });
    await db.delete(schema.userRoles).where(eq(schema.userRoles.userId, record.userId));
    await db.insert(schema.userRoles).values(roleIds.map((roleId) => ({ userId: record.userId, roleId })));
    return record;
  };
  return {
    async list() {
      return grantsFromRows(await query());
    },
    async get(userId) {
      return grantsFromRows(await query([userId]))[0];
    },
    async listByRole(roleId) {
      const rows = await db.select({ userId: schema.userRoles.userId }).from(schema.userRoles).where(eq(schema.userRoles.roleId, roleId));
      const userIds = rows.map((row: { userId: string }) => row.userId);
      return userIds.length === 0 ? [] : grantsFromRows(await query(userIds));
    },
    put: (record) => inTransaction ? putInDatabase(record) : atomic((repository) => repository.grants.put(record)),
    async delete(userId) {
      return mutate(async () => {
        const result = await db.delete(schema.grants).where(eq(schema.grants.userId, userId));
        return Number(result.changes) > 0;
      });
    },
  };
}

function sessionCollection(db: any, mutate: <R>(operation: () => Promise<R>) => Promise<R>): ControlPlaneSessionCollection {
  const fromRows = (rows: Array<{ session: Record<string, unknown>; userId: string }>) => rows.map((row) => (
    recordFromDatabase(userRecordSchemas.sessions, { ...row.session, userId: row.userId })
  ));
  const query = () => db.select({ session: schema.sessions, userId: schema.identities.userId })
    .from(schema.sessions).innerJoin(schema.identities, eq(schema.sessions.identityId, schema.identities.id));
  return {
    async list() { return fromRows(await query()); },
    async get(id) { return fromRows(await query().where(eq(schema.sessions.id, id)).limit(1))[0]; },
    async listByUser(userId) { return fromRows(await query().where(eq(schema.identities.userId, userId))); },
    async put(input) {
      return mutate(async () => {
        const record = userRecordSchemas.sessions.parse(input);
        const identityRows = await db.select({ userId: schema.identities.userId }).from(schema.identities).where(eq(schema.identities.id, record.identityId)).limit(1);
        if (identityRows[0]?.userId !== record.userId) throw new Error("Session identity does not belong to the requested user.");
        const { userId: _derivedUserId, ...stored } = record;
        await db.insert(schema.sessions).values(stored).onConflictDoUpdate({
          target: schema.sessions.id,
          set: Object.fromEntries(Object.entries(stored).filter(([key]) => key !== "id")),
        });
        return record;
      });
    },
    async delete(id) {
      return mutate(async () => {
        const result = await db.delete(schema.sessions).where(eq(schema.sessions.id, id));
        return Number(result.changes) > 0;
      });
    },
  };
}

function approvalCollection(db: any, mutate: <R>(operation: () => Promise<R>) => Promise<R>): ControlPlaneApprovalCollection {
  const base = collection<ExternalIdentityApprovalRecord>(db, schema.approvals, userRecordSchemas.approvals, mutate);
  return {
    ...base,
    async findActivePending(providerId, subject, timestamp) {
      const rows = await db.select().from(schema.approvals).where(and(
        eq(schema.approvals.providerId, providerId), eq(schema.approvals.subject, subject),
        eq(schema.approvals.status, "pending"), gt(schema.approvals.expiresAt, timestamp),
      )).limit(1);
      return rows[0] ? recordFromDatabase(userRecordSchemas.approvals, rows[0]) : undefined;
    },
    async hasActivePendingForProvider(providerId, timestamp) {
      const rows = await db.select({ id: schema.approvals.id }).from(schema.approvals).where(and(
        eq(schema.approvals.providerId, providerId), eq(schema.approvals.status, "pending"), gt(schema.approvals.expiresAt, timestamp),
      )).limit(1);
      return rows.length > 0;
    },
  };
}

function gitAssignmentCollection(db: any, mutate: <R>(operation: () => Promise<R>) => Promise<R>): ControlPlaneGitAssignmentCollection {
  const base = collection(db, schema.gitAssignments, p0RecordSchemas.gitAssignments, mutate);
  return {
    ...base,
    putIfRevision(input, expectedRevision) {
      return mutate(async () => {
        const record = p0RecordSchemas.gitAssignments.parse(input);
        if (expectedRevision === undefined) {
          const result = await db.insert(schema.gitAssignments).values(record).onConflictDoNothing();
          return Number(result.changes) > 0;
        }
        const { id: _id, ...set } = record;
        const result = await db.update(schema.gitAssignments).set(set).where(and(
          eq(schema.gitAssignments.id, record.id),
          eq(schema.gitAssignments.assignmentRevision, expectedRevision),
        ));
        return Number(result.changes) > 0;
      });
    },
  };
}

function gitProvisioningCollection(db: any, mutate: <R>(operation: () => Promise<R>) => Promise<R>): ControlPlaneGitProvisioningCollection {
  const base = collection(db, schema.gitProvisioningIntents, p0RecordSchemas.gitProvisioningIntents, mutate);
  return {
    ...base,
    insert(input) {
      return mutate(async () => {
        const record = p0RecordSchemas.gitProvisioningIntents.parse(input);
        const result = await db.insert(schema.gitProvisioningIntents).values(record).onConflictDoNothing();
        return Number(result.changes) > 0;
      });
    },
  };
}

function gitAuditCollection(db: any, mutate: <R>(operation: () => Promise<R>) => Promise<R>): ControlPlaneGitAuditCollection {
  const base = collection(db, schema.gitAudit, p0RecordSchemas.gitAudit, mutate);
  return {
    list: base.list,
    get: base.get,
    append(input) {
      return mutate(async () => {
        const record = p0RecordSchemas.gitAudit.parse(input);
        await db.insert(schema.gitAudit).values(record);
      });
    },
  };
}

function cloudDeviceTrustRepository(db: any, mutate: <R>(operation: () => Promise<R>) => Promise<R>): ControlPlaneCloudDeviceTrustRepository {
  const pinContext = (context: CloudDeviceAccessContext) => and(
    eq(schema.cloudDevicePins.bindingId, context.bindingId),
    eq(schema.cloudDevicePins.accountId, context.accountId),
    eq(schema.cloudDevicePins.ownerAccountId, context.ownerAccountId),
    eq(schema.cloudDevicePins.accessMode, context.accessMode),
    context.shareGrantId === undefined ? isNull(schema.cloudDevicePins.shareGrantId) : eq(schema.cloudDevicePins.shareGrantId, context.shareGrantId),
    eq(schema.cloudDevicePins.cloudAccessRoleId, context.cloudAccessRoleId),
    eq(schema.cloudDevicePins.devicePublicKey, context.devicePublicKey),
  );
  const requestContext = (context: CloudDeviceAccessContext) => and(
    eq(schema.cloudDeviceTrustRequests.bindingId, context.bindingId),
    eq(schema.cloudDeviceTrustRequests.accountId, context.accountId),
    eq(schema.cloudDeviceTrustRequests.ownerAccountId, context.ownerAccountId),
    eq(schema.cloudDeviceTrustRequests.accessMode, context.accessMode),
    context.shareGrantId === undefined ? isNull(schema.cloudDeviceTrustRequests.shareGrantId) : eq(schema.cloudDeviceTrustRequests.shareGrantId, context.shareGrantId),
    eq(schema.cloudDeviceTrustRequests.cloudAccessRoleId, context.cloudAccessRoleId),
    eq(schema.cloudDeviceTrustRequests.devicePublicKey, context.devicePublicKey),
  );
  return {
    async findActivePin(context) {
      const rows = await db.select().from(schema.cloudDevicePins).where(and(pinContext(context), eq(schema.cloudDevicePins.status, "active"))).limit(1);
      return rows[0] ? parseStoredCloudDevicePinRecord(rows[0]) : undefined;
    },
    async getPin(id) {
      const rows = await db.select().from(schema.cloudDevicePins).where(eq(schema.cloudDevicePins.id, id)).limit(1);
      return rows[0] ? parseStoredCloudDevicePinRecord(rows[0]) : undefined;
    },
    async listPins(bindingId) {
      const rows = await db.select().from(schema.cloudDevicePins).where(eq(schema.cloudDevicePins.bindingId, bindingId)).orderBy(desc(schema.cloudDevicePins.approvedAt));
      return rows.map((row: Record<string, unknown>) => parseStoredCloudDevicePinRecord(row));
    },
    putPin(input) {
      return mutate(async () => {
        const record = CloudDevicePinRecordSchema.parse(input);
        const values = cloudDevicePinRowForDatabase(record);
        await db.insert(schema.cloudDevicePins).values(values).onConflictDoUpdate({
          target: schema.cloudDevicePins.id,
          set: Object.fromEntries(Object.entries(values).filter(([key]) => key !== "id")),
        });
        return record;
      });
    },
    putPinIfStatus(input, expectedStatus, expectedRevision) {
      return mutate(async () => {
        const record = CloudDevicePinRecordSchema.parse(input);
        const values = cloudDevicePinRowForDatabase(record);
        const rows = await db.update(schema.cloudDevicePins).set(values)
          .where(and(
            eq(schema.cloudDevicePins.id, record.id),
            eq(schema.cloudDevicePins.status, expectedStatus),
            ...(expectedRevision === undefined ? [] : [eq(schema.cloudDevicePins.revision, expectedRevision)]),
          ))
          .returning({ id: schema.cloudDevicePins.id });
        return rows.length === 1;
      });
    },
    async findPendingRequest(context) {
      const rows = await db.select().from(schema.cloudDeviceTrustRequests).where(and(requestContext(context), eq(schema.cloudDeviceTrustRequests.status, "pending"))).limit(1);
      return rows[0] ? parseStoredCloudDeviceTrustRequestRecord(rows[0]) : undefined;
    },
    async getRequest(id) {
      const rows = await db.select().from(schema.cloudDeviceTrustRequests).where(eq(schema.cloudDeviceTrustRequests.id, id)).limit(1);
      return rows[0] ? parseStoredCloudDeviceTrustRequestRecord(rows[0]) : undefined;
    },
    async latestRequest(context) {
      const rows = await db.select().from(schema.cloudDeviceTrustRequests).where(requestContext(context))
        .orderBy(desc(schema.cloudDeviceTrustRequests.requestedAt), desc(schema.cloudDeviceTrustRequests.id)).limit(1);
      return rows[0] ? parseStoredCloudDeviceTrustRequestRecord(rows[0]) : undefined;
    },
    async listRequests(bindingId) {
      const rows = await db.select().from(schema.cloudDeviceTrustRequests).where(eq(schema.cloudDeviceTrustRequests.bindingId, bindingId)).orderBy(desc(schema.cloudDeviceTrustRequests.requestedAt));
      return rows.map((row: Record<string, unknown>) => parseStoredCloudDeviceTrustRequestRecord(row));
    },
    putRequest(input) {
      return mutate(async () => {
        const record = CloudDeviceTrustRequestRecordSchema.parse(input);
        const values = cloudDeviceTrustRequestRowForDatabase(record);
        await db.insert(schema.cloudDeviceTrustRequests).values(values).onConflictDoUpdate({
          target: schema.cloudDeviceTrustRequests.id,
          set: Object.fromEntries(Object.entries(values).filter(([key]) => key !== "id")),
        });
        return record;
      });
    },
    putRequestIfStatus(input, expectedStatus, expectedRevision) {
      return mutate(async () => {
        const record = CloudDeviceTrustRequestRecordSchema.parse(input);
        const values = cloudDeviceTrustRequestRowForDatabase(record);
        const rows = await db.update(schema.cloudDeviceTrustRequests).set(values)
          .where(and(
            eq(schema.cloudDeviceTrustRequests.id, record.id),
            eq(schema.cloudDeviceTrustRequests.status, expectedStatus),
            ...(expectedRevision === undefined ? [] : [eq(schema.cloudDeviceTrustRequests.revision, expectedRevision)]),
          ))
          .returning({ id: schema.cloudDeviceTrustRequests.id });
        return rows.length === 1;
      });
    },
    async listAudit(bindingId, limit = 500) {
      const rows = await db.select().from(schema.cloudDeviceTrustAudit).where(eq(schema.cloudDeviceTrustAudit.bindingId, bindingId))
        .orderBy(desc(schema.cloudDeviceTrustAudit.createdAt)).limit(Math.min(Math.max(limit, 1), 5_000));
      return rows.map((row: Record<string, unknown>) => parseStoredCloudDeviceTrustAuditRecord(row));
    },
    appendAudit(input) {
      return mutate(async () => {
        const record = CloudDeviceTrustAuditRecordSchema.parse(input);
        await db.insert(schema.cloudDeviceTrustAudit).values(rowForDatabase(record as Record<string, unknown>));
      });
    },
    async getRevision(bindingId) {
      const rows = await db.select({ revision: schema.cloudDeviceTrustRevisions.revision })
        .from(schema.cloudDeviceTrustRevisions)
        .where(eq(schema.cloudDeviceTrustRevisions.bindingId, bindingId))
        .limit(1);
      return rows[0]?.revision ?? 0;
    },
    advanceRevision(bindingId, minimum) {
      return mutate(async () => {
        const candidate = Math.max(1, Math.trunc(minimum) + 1);
        const rows = await db.insert(schema.cloudDeviceTrustRevisions)
          .values({ bindingId, revision: candidate })
          .onConflictDoUpdate({
            target: schema.cloudDeviceTrustRevisions.bindingId,
            set: { revision: sql`max(${schema.cloudDeviceTrustRevisions.revision} + 1, ${candidate})` },
          })
          .returning({ revision: schema.cloudDeviceTrustRevisions.revision });
        return rows[0]?.revision ?? candidate;
      });
    },
  };
}

function thctlInstanceApprovalCollection(db: any, mutate: <R>(operation: () => Promise<R>) => Promise<R>): ControlPlaneThctlInstanceApprovalCollection {
  const table = schema.thctlInstanceApprovals;
  const parse = (row: Record<string, unknown>) => recordFromDatabase(ThctlInstanceApprovalRecordSchema, row);
  return {
    async list() {
      const rows = await db.select().from(table).orderBy(asc(table.instanceId));
      return rows.map(parse);
    },
    async get(instanceId) {
      const rows = await db.select().from(table).where(eq(table.instanceId, instanceId)).limit(1);
      return rows[0] ? parse(rows[0]) : undefined;
    },
    async put(input) {
      return mutate(async () => {
        const record = ThctlInstanceApprovalRecordSchema.parse(input);
        const values = { ...record, identityId: record.identityId ?? null, devicePinId: record.devicePinId ?? null, deviceSessionId: record.deviceSessionId ?? null };
        await db.insert(table).values(values as any).onConflictDoUpdate({
          target: table.instanceId,
          set: values,
        });
        return record;
      });
    },
    async delete(instanceId) {
      return mutate(async () => {
        const result = await db.delete(table).where(eq(table.instanceId, instanceId));
        return Number(result.changes) > 0;
      });
    },
    async deleteForUser(userId) {
      return mutate(async () => {
        const result = await db.delete(table).where(eq(table.userId, userId));
        return Number(result.changes);
      });
    },
  };
}

function repositoryFor(
  db: any,
  close: () => Promise<void>,
  client: DatabaseSync,
  inTransaction = false,
  queue = new MutationQueue(),
): ControlPlaneUserRepository {
  let repository: ControlPlaneUserRepository;
  const mutate = <T>(operation: () => Promise<T>) => inTransaction ? operation() : queue.run(operation);
  const transaction = async <T>(operation: (repository: ControlPlaneUserRepository) => Promise<T>) => {
    if (inTransaction) return operation(repository);
    return mutate(async () => {
      client.exec("BEGIN IMMEDIATE");
      try {
        const result = await operation(repositoryFor(db, async () => {}, client, true, queue));
        client.exec("COMMIT");
        return result;
      } catch (error) {
        client.exec("ROLLBACK");
        throw error;
      }
    });
  };
  repository = {
    dialect: "sqlite",
    users: collection(db, schema.users, userRecordSchemas.users, mutate),
    identities: identityCollection(db, mutate),
    roles: collection(db, schema.roles, userRecordSchemas.roles, mutate),
    grants: grantCollection(db, transaction, mutate, inTransaction),
    sessions: sessionCollection(db, mutate),
    providers: collection(db, schema.providers, userRecordSchemas.providers, mutate),
    approvals: approvalCollection(db, mutate),
    audit: collection(db, schema.audit, userRecordSchemas.audit, mutate),
    nodes: collection(db, schema.nodes, p0RecordSchemas.nodes, mutate),
    pairingRevocations: collection(db, schema.pairingRevocations, p0RecordSchemas.pairingRevocations, mutate),
    models: collection(db, schema.models, p0RecordSchemas.models, mutate),
    modelPendingNodeEdits: modelPendingNodeEditCollection(db, mutate),
    chatBridges: collection(db, schema.chatBridges, p0RecordSchemas.chatBridges, mutate),
    chatSessions: collection(db, schema.chatSessions, p0RecordSchemas.chatSessions, mutate),
    gitCredentials: collection(db, schema.gitCredentials, p0RecordSchemas.gitCredentials, mutate),
    gitAssignments: gitAssignmentCollection(db, mutate),
    gitProvisioningIntents: gitProvisioningCollection(db, mutate),
    gitAudit: gitAuditCollection(db, mutate),
    cloudDeviceTrust: cloudDeviceTrustRepository(db, mutate),
    thctlInstanceApprovals: thctlInstanceApprovalCollection(db, mutate),
    triggerTemplates: triggerTemplateCollection(db, mutate),
    triggerCatalog: createTriggerCatalogRepository(db, {
      members: schema.triggerTemplateMembers,
      snapshots: schema.triggerTemplateSnapshots,
      presence: schema.sessionTriggerPresence,
      instanceRevisions: schema.triggerInstanceCatalogRevisions,
      revisions: schema.triggerCatalogRevisions,
      changes: schema.triggerCatalogChanges,
    }),
    notificationReads: notificationReadRepository(db, schema, "sqlite", inTransaction ? undefined : transaction),
    notificationPush: notificationPushRepository(db, schema, mutate),
    thMiniAppCatalog: createThMiniAppCatalogRepository(db, {
      sources: schema.thMiniAppCatalogSources,
      snapshots: schema.thMiniAppCatalogSnapshots,
      revisions: schema.thMiniAppCatalogRevisions,
    }),
    browserPolicy: {
      async get() {
        const [row] = await db.select().from(schema.metadata).where(eq(schema.metadata.key, "embedded_browser")).limit(1);
        return row?.value;
      },
      async put(value) {
        await mutate(() => db.insert(schema.metadata).values({ key: "embedded_browser", value }).onConflictDoUpdate({ target: schema.metadata.key, set: { value } }));
      },
    },
    desktopTurn: {
      async get() {
        const rows = await db.select().from(schema.metadata).where(eq(schema.metadata.key, "desktop_turn")).limit(1);
        return rows[0] ? DesktopTurnRecordSchema.parse(rows[0].value) : undefined;
      },
      async put(record) {
        const value = DesktopTurnRecordSchema.parse(record);
        await mutate(() => db.insert(schema.metadata).values({ key: "desktop_turn", value }).onConflictDoUpdate({ target: schema.metadata.key, set: { value } }));
      },
    },
    async metadata() {
      const rows = await db.select().from(schema.metadata).where(eq(schema.metadata.key, "user_store")).limit(1);
      return (rows[0]?.value || { schemaVersion: 1 }) as ControlPlaneUserStoreMetadata;
    },
    async putMetadata(value) {
      await mutate(() => db.insert(schema.metadata).values({ key: "user_store", value }).onConflictDoUpdate({ target: schema.metadata.key, set: { value } }));
    },
    async migration(id) {
      const rows = await db.select().from(schema.migrationLedger).where(eq(schema.migrationLedger.id, id)).limit(1);
      return rows[0];
    },
    async putMigration(record) {
      record = ControlPlaneMigrationLedgerRecordSchema.parse(record);
      await mutate(() => db.insert(schema.migrationLedger).values(record).onConflictDoUpdate({
        target: schema.migrationLedger.id,
        set: { checksum: record.checksum, appliedAt: record.appliedAt, details: record.details },
      }));
    },
    transaction,
    close,
  };
  return repository;
}

export async function createSqliteUserRepository(databasePath: string): Promise<ControlPlaneUserRepository> {
  try {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true, mode: 0o700 });
    fs.chmodSync(path.dirname(databasePath), 0o700);
    const client = new DatabaseSync(databasePath);
    fs.chmodSync(databasePath, 0o600);
    try { migrate(client); } catch (error) {
      client.close();
      throw databaseStartupError("sqlite", "migrate", error);
    }
    for (const sidecar of [`${databasePath}-wal`, `${databasePath}-shm`]) {
      if (fs.existsSync(sidecar)) fs.chmodSync(sidecar, 0o600);
    }
    const db = drizzle({ client });
    return repositoryFor(db, async () => client.close(), client);
  } catch (error) {
    if ((error as { code?: string }).code === "CONTROL_PLANE_DATABASE_MIGRATE_FAILED") throw error;
    throw databaseStartupError("sqlite", "connect", error);
  }
}

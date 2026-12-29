import { DesktopTurnRecordSchema } from "../../remote-desktop/turn-record.ts";
import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { z } from "zod";
import type { ExternalIdentityApprovalRecord, UserAccessGrantRecord } from "../user-records.ts";
import { postgresqlMigrations } from "./migrations/index.ts";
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
import * as schema from "./schema-postgresql.ts";

function quoteIdentifier(identifier: string) {
  return `"${identifier.replaceAll('"', '""')}"`;
}

async function migrate(pool: Pool, schemaName: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`task-handoff:user-access:${schemaName}`]);
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdentifier(schemaName)}`);
    await client.query(`SET LOCAL search_path TO ${quoteIdentifier(schemaName)}`);
    await client.query(`CREATE TABLE IF NOT EXISTS cp_migration_ledger (
      id TEXT PRIMARY KEY NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL, details JSONB NOT NULL
    )`);
    for (const migration of postgresqlMigrations) {
      const current = await client.query<{ checksum: string }>("SELECT checksum FROM cp_migration_ledger WHERE id = $1", [migration.id]);
      if (current.rows[0]) {
        if (current.rows[0].checksum !== migration.checksum) throw new Error(`Migration checksum mismatch for ${migration.id}.`);
        continue;
      }
      await client.query(migration.sql);
      await client.query(
        "INSERT INTO cp_migration_ledger (id, checksum, applied_at, details) VALUES ($1, $2, $3, $4)",
        [migration.id, migration.checksum, new Date().toISOString(), { dialect: "postgresql" }],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function collection<T extends { id: string }>(db: any, table: any, recordSchema: z.ZodType<T>): InsertableCollection<T> {
  return {
    async insert(input) {
      const values = rowForDatabase(recordSchema.parse(input) as Record<string, unknown>);
      const rows = await db.insert(table).values(values).onConflictDoNothing().returning({ id: table.id });
      return rows.length > 0;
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
      const record = recordSchema.parse(input);
      const values = rowForDatabase(record as Record<string, unknown>);
      const set = Object.fromEntries(Object.entries(values).filter(([key]) => key !== "id"));
      await db.insert(table).values(values as any).onConflictDoUpdate({ target: table.id, set: set as any });
      return recordFromDatabase(recordSchema, values);
    },
    async delete(id) {
      const rows = await db.delete(table).where(eq(table.id, id)).returning({ id: table.id });
      return rows.length > 0;
    },
  };
}

function triggerTemplateCollection(db: any) {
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
    },
    async delete(id: string) {
      const rows = await db.delete(table).where(eq(table.id, id)).returning({ id: table.id });
      return rows.length > 0;
    },
  };
}

function modelPendingNodeEditCollection(db: any): ControlPlaneModelPendingNodeEditCollection {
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
    async put(input) {
      const record = p0RecordSchemas.modelPendingNodeEdits.parse(input);
      const values = rowForDatabase(record as Record<string, unknown>);
      const set = Object.fromEntries(Object.entries(values).filter(([key]) => key !== "id"));
      await db.insert(table).values(values as any).onConflictDoUpdate({ target: [table.modelId, table.nodeId], set: set as any });
      return parse(values);
    },
    async delete(modelId, nodeId) {
      const rows = await db.delete(table).where(identity(modelId, nodeId)).returning({ id: table.id });
      return rows.length > 0;
    },
    async deleteIfCiphertext(modelId, nodeId, patchCiphertext) {
      const rows = await db.delete(table)
        .where(and(identity(modelId, nodeId), eq(table.patchCiphertext, patchCiphertext)))
        .returning({ id: table.id });
      return rows.length > 0;
    },
    async deleteForNode(nodeId) {
      const rows = await db.delete(table).where(eq(table.nodeId, nodeId)).returning({ id: table.id });
      return rows.length;
    },
  };
}

function identityCollection(db: any): ControlPlaneIdentityCollection {
  const base = collection(db, schema.identities, userRecordSchemas.identities);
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

function grantCollection(db: any, atomic: <T>(operation: (repository: ControlPlaneUserRepository) => Promise<T>) => Promise<T>, inTransaction: boolean): ControlPlaneGrantCollection {
  const query = (userIds?: string[]) => {
    const statement = db.select({ grant: schema.grants, roleId: schema.userRoles.roleId }).from(schema.grants)
      .innerJoin(schema.userRoles, eq(schema.grants.userId, schema.userRoles.userId));
    return userIds ? statement.where(inArray(schema.grants.userId, userIds)) : statement;
  };
  const get = async (userId: string) => {
    return grantsFromRows(await query([userId]))[0];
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
    get,
    async listByRole(roleId) {
      const rows = await db.select({ userId: schema.userRoles.userId }).from(schema.userRoles).where(eq(schema.userRoles.roleId, roleId));
      const userIds = rows.map((row: { userId: string }) => row.userId);
      return userIds.length === 0 ? [] : grantsFromRows(await query(userIds));
    },
    put: (record) => inTransaction ? putInDatabase(record) : atomic((repository) => repository.grants.put(record)),
    async delete(userId) {
      const rows = await db.delete(schema.grants).where(eq(schema.grants.userId, userId)).returning({ userId: schema.grants.userId });
      return rows.length > 0;
    },
  };
}

function sessionCollection(db: any): ControlPlaneSessionCollection {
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
      const record = userRecordSchemas.sessions.parse(input);
      const identityRows = await db.select({ userId: schema.identities.userId }).from(schema.identities).where(eq(schema.identities.id, record.identityId)).limit(1);
      if (identityRows[0]?.userId !== record.userId) throw new Error("Session identity does not belong to the requested user.");
      const { userId: _derivedUserId, ...stored } = record;
      await db.insert(schema.sessions).values(stored).onConflictDoUpdate({
        target: schema.sessions.id,
        set: Object.fromEntries(Object.entries(stored).filter(([key]) => key !== "id")),
      });
      return record;
    },
    async delete(id) {
      const rows = await db.delete(schema.sessions).where(eq(schema.sessions.id, id)).returning({ id: schema.sessions.id });
      return rows.length > 0;
    },
  };
}

function approvalCollection(db: any): ControlPlaneApprovalCollection {
  const base = collection<ExternalIdentityApprovalRecord>(db, schema.approvals, userRecordSchemas.approvals);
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

function gitAssignmentCollection(db: any): ControlPlaneGitAssignmentCollection {
  const base = collection(db, schema.gitAssignments, p0RecordSchemas.gitAssignments);
  return {
    ...base,
    async putIfRevision(input, expectedRevision) {
      const record = p0RecordSchemas.gitAssignments.parse(input);
      if (expectedRevision === undefined) {
        const rows = await db.insert(schema.gitAssignments).values(record).onConflictDoNothing().returning({ id: schema.gitAssignments.id });
        return rows.length > 0;
      }
      const { id: _id, ...set } = record;
      const rows = await db.update(schema.gitAssignments).set(set).where(and(
        eq(schema.gitAssignments.id, record.id),
        eq(schema.gitAssignments.assignmentRevision, expectedRevision),
      )).returning({ id: schema.gitAssignments.id });
      return rows.length > 0;
    },
  };
}

function gitProvisioningCollection(db: any): ControlPlaneGitProvisioningCollection {
  const base = collection(db, schema.gitProvisioningIntents, p0RecordSchemas.gitProvisioningIntents);
  return {
    ...base,
    async insert(input) {
      const record = p0RecordSchemas.gitProvisioningIntents.parse(input);
      const rows = await db.insert(schema.gitProvisioningIntents).values(record).onConflictDoNothing().returning({ id: schema.gitProvisioningIntents.id });
      return rows.length > 0;
    },
  };
}

function gitAuditCollection(db: any): ControlPlaneGitAuditCollection {
  const base = collection(db, schema.gitAudit, p0RecordSchemas.gitAudit);
  return {
    list: base.list,
    get: base.get,
    async append(input) {
      const record = p0RecordSchemas.gitAudit.parse(input);
      await db.insert(schema.gitAudit).values(record);
    },
  };
}

function cloudDeviceTrustRepository(db: any): ControlPlaneCloudDeviceTrustRepository {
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
    async putPin(input) {
      const record = CloudDevicePinRecordSchema.parse(input);
      const values = cloudDevicePinRowForDatabase(record);
      await db.insert(schema.cloudDevicePins).values(values).onConflictDoUpdate({
        target: schema.cloudDevicePins.id,
        set: Object.fromEntries(Object.entries(values).filter(([key]) => key !== "id")),
      });
      return record;
    },
    async putPinIfStatus(input, expectedStatus, expectedRevision) {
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
    async putRequest(input) {
      const record = CloudDeviceTrustRequestRecordSchema.parse(input);
      const values = cloudDeviceTrustRequestRowForDatabase(record);
      await db.insert(schema.cloudDeviceTrustRequests).values(values).onConflictDoUpdate({
        target: schema.cloudDeviceTrustRequests.id,
        set: Object.fromEntries(Object.entries(values).filter(([key]) => key !== "id")),
      });
      return record;
    },
    async putRequestIfStatus(input, expectedStatus, expectedRevision) {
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
    },
    async listAudit(bindingId, limit = 500) {
      const rows = await db.select().from(schema.cloudDeviceTrustAudit).where(eq(schema.cloudDeviceTrustAudit.bindingId, bindingId))
        .orderBy(desc(schema.cloudDeviceTrustAudit.createdAt)).limit(Math.min(Math.max(limit, 1), 5_000));
      return rows.map((row: Record<string, unknown>) => parseStoredCloudDeviceTrustAuditRecord(row));
    },
    async appendAudit(input) {
      const record = CloudDeviceTrustAuditRecordSchema.parse(input);
      await db.insert(schema.cloudDeviceTrustAudit).values(rowForDatabase(record as Record<string, unknown>));
    },
    async getRevision(bindingId) {
      const rows = await db.select({ revision: schema.cloudDeviceTrustRevisions.revision })
        .from(schema.cloudDeviceTrustRevisions)
        .where(eq(schema.cloudDeviceTrustRevisions.bindingId, bindingId))
        .limit(1);
      return rows[0]?.revision ?? 0;
    },
    async advanceRevision(bindingId, minimum) {
      const candidate = Math.max(1, Math.trunc(minimum) + 1);
      const rows = await db.insert(schema.cloudDeviceTrustRevisions)
        .values({ bindingId, revision: candidate })
        .onConflictDoUpdate({
          target: schema.cloudDeviceTrustRevisions.bindingId,
          set: { revision: sql`greatest(${schema.cloudDeviceTrustRevisions.revision} + 1, ${candidate})` },
        })
        .returning({ revision: schema.cloudDeviceTrustRevisions.revision });
      return rows[0]?.revision ?? candidate;
    },
  };
}

function thctlInstanceApprovalCollection(db: any): ControlPlaneThctlInstanceApprovalCollection {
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
      const record = ThctlInstanceApprovalRecordSchema.parse(input);
      const values = { ...record, identityId: record.identityId ?? null, devicePinId: record.devicePinId ?? null, deviceSessionId: record.deviceSessionId ?? null };
      await db.insert(table).values(values as any).onConflictDoUpdate({
        target: table.instanceId,
          set: values,
      });
        return record;
    },
    async delete(instanceId) {
      const rows = await db.delete(table).where(eq(table.instanceId, instanceId)).returning({ instanceId: table.instanceId });
      return rows.length > 0;
    },
    async deleteForUser(userId) {
      const rows = await db.delete(table).where(eq(table.userId, userId)).returning({ instanceId: table.instanceId });
      return rows.length;
    },
  };
}

function repositoryFor(db: any, close: () => Promise<void>, inTransaction = false): ControlPlaneUserRepository {
  let repository: ControlPlaneUserRepository;
  const transaction = async <T>(operation: (repository: ControlPlaneUserRepository) => Promise<T>) => {
    if (inTransaction) return operation(repository);
    return db.transaction(async (transactionDb: unknown) => operation(repositoryFor(transactionDb, async () => {}, true)));
  };
  repository = {
    dialect: "postgresql",
    users: collection(db, schema.users, userRecordSchemas.users),
    identities: identityCollection(db),
    roles: collection(db, schema.roles, userRecordSchemas.roles),
    grants: grantCollection(db, transaction, inTransaction),
    sessions: sessionCollection(db),
    providers: collection(db, schema.providers, userRecordSchemas.providers),
    approvals: approvalCollection(db),
    audit: collection(db, schema.audit, userRecordSchemas.audit),
    nodes: collection(db, schema.nodes, p0RecordSchemas.nodes),
    pairingRevocations: collection(db, schema.pairingRevocations, p0RecordSchemas.pairingRevocations),
    models: collection(db, schema.models, p0RecordSchemas.models),
    modelPendingNodeEdits: modelPendingNodeEditCollection(db),
    chatBridges: collection(db, schema.chatBridges, p0RecordSchemas.chatBridges),
    chatSessions: collection(db, schema.chatSessions, p0RecordSchemas.chatSessions),
    gitCredentials: collection(db, schema.gitCredentials, p0RecordSchemas.gitCredentials),
    gitAssignments: gitAssignmentCollection(db),
    gitProvisioningIntents: gitProvisioningCollection(db),
    gitAudit: gitAuditCollection(db),
    cloudDeviceTrust: cloudDeviceTrustRepository(db),
    thctlInstanceApprovals: thctlInstanceApprovalCollection(db),
    triggerTemplates: triggerTemplateCollection(db),
    triggerCatalog: createTriggerCatalogRepository(db, {
      members: schema.triggerTemplateMembers,
      snapshots: schema.triggerTemplateSnapshots,
      presence: schema.sessionTriggerPresence,
      instanceRevisions: schema.triggerInstanceCatalogRevisions,
      revisions: schema.triggerCatalogRevisions,
      changes: schema.triggerCatalogChanges,
    }),
    notificationReads: notificationReadRepository(db, schema, "postgresql", inTransaction ? undefined : transaction),
    notificationPush: notificationPushRepository(db, schema),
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
        await db.insert(schema.metadata).values({ key: "embedded_browser", value }).onConflictDoUpdate({ target: schema.metadata.key, set: { value } });
      },
    },
    desktopTurn: {
      async get() {
        const rows = await db.select().from(schema.metadata).where(eq(schema.metadata.key, "desktop_turn")).limit(1);
        return rows[0] ? DesktopTurnRecordSchema.parse(rows[0].value) : undefined;
      },
      async put(record) {
        const value = DesktopTurnRecordSchema.parse(record);
        await db.insert(schema.metadata).values({ key: "desktop_turn", value }).onConflictDoUpdate({ target: schema.metadata.key, set: { value } });
      },
    },
    async metadata() {
      const rows = await db.select().from(schema.metadata).where(eq(schema.metadata.key, "user_store")).limit(1);
      return (rows[0]?.value || { schemaVersion: 1 }) as ControlPlaneUserStoreMetadata;
    },
    async putMetadata(value) {
      await db.insert(schema.metadata).values({ key: "user_store", value }).onConflictDoUpdate({ target: schema.metadata.key, set: { value } });
    },
    async migration(id) {
      const rows = await db.select().from(schema.migrationLedger).where(eq(schema.migrationLedger.id, id)).limit(1);
      return rows[0];
    },
    async putMigration(record) {
      record = ControlPlaneMigrationLedgerRecordSchema.parse(record);
      await db.insert(schema.migrationLedger).values(record).onConflictDoUpdate({
        target: schema.migrationLedger.id,
        set: { checksum: record.checksum, appliedAt: record.appliedAt, details: record.details },
      });
    },
    transaction,
    close,
  };
  return repository;
}

export async function createPostgresqlUserRepository(options: { connectionString: string; schema: string }): Promise<ControlPlaneUserRepository> {
  const pool = new Pool({
    connectionString: options.connectionString,
    options: `-c search_path=${options.schema}`,
    application_name: "task-handoff-control-plane",
  });
  try { await pool.query("SELECT 1"); } catch (error) {
    await pool.end().catch(() => {});
    throw databaseStartupError("postgresql", "connect", error);
  }
  try {
    await migrate(pool, options.schema);
    return repositoryFor(drizzle({ client: pool }), () => pool.end());
  } catch (error) {
    await pool.end().catch(() => {});
    throw databaseStartupError("postgresql", "migrate", error);
  }
}

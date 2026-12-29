import type { z } from "zod";
import type { NotificationReadScope, PreferenceHistory, SourceRevisions } from "../../notifications/preferences.ts";
import type { NotificationPreferences, NotificationPreferencesMutation } from "@task-handoff/protocol/notification-center";
import type { SessionTriggerMemberDirectorySnapshot, TriggerTemplate } from "@task-handoff/protocol/triggers";
import type { DesktopTurnRepository } from "../../remote-desktop/turn-record.ts";
import { databaseStartupError } from "./migrations.ts";
import type {
  TriggerCatalogChangeRecord,
  TriggerSessionPresenceRecord,
  TriggerTemplateSnapshotRecord,
  TriggerTemplateMemberRecord,
} from "./trigger-catalog-records.ts";
import type { ControlPlaneTriggerTemplateRecord } from "./trigger-template-records.ts";
import {
  p0RecordSchemas,
  type ChatBridgeRecord,
  type ChatSessionRecord,
  type GitAssignmentRecord,
  type GitAuditRecord,
  type GitCredentialRecord,
  type GitProvisioningIntentRecord,
  type ModelPendingNodeEditRecord,
  type ModelRecord,
  type NodeConfigRecord,
  type PairingRevokeRecord,
} from "./p0-records.ts";
import {
  ExternalIdentityApprovalRecordSchema,
  IdentityProviderRecordSchema,
  LoginIdentityRecordSchema,
  RoleDefinitionRecordSchema,
  UserAccessGrantRecordSchema,
  UserAccountRecordSchema,
  UserSessionRecordSchema,
  UserAuditRecordSchema,
  type ExternalIdentityApprovalRecord,
  type IdentityProviderRecord,
  type LoginIdentityRecord,
  type RoleDefinitionRecord,
  type UserAccessGrantRecord,
  type UserAccountRecord,
  type UserSessionRecord,
  type UserAuditRecord,
} from "../../auth/user-records.ts";
import type {
  CloudDevicePinRecord,
  CloudDeviceTrustAuditRecord,
  CloudDeviceTrustRequestRecord,
} from "../../auth/database/cloud-device-trust-records.ts";
import type { CloudDeviceAccessContext } from "../../device-trust/access-context.ts";
import type { ThctlInstanceApprovalRecord } from "../../instances/thctl-instance-approval-record.ts";
import type {
  ThMiniAppCatalogSnapshotRecord,
  ThMiniAppCatalogSourceRecord,
} from "./th-mini-app-catalog-records.ts";
export type { CloudDeviceAccessContext } from "../../device-trust/access-context.ts";

export type ControlPlaneUserStoreMetadata = { schemaVersion: 1; initializedAt?: string };
export type ControlPlaneMigrationLedgerRecord = { id: string; checksum: string; appliedAt: string; details: Record<string, unknown> };

export type ControlPlaneRecordCollection<T extends { id: string }> = {
  list(): Promise<T[]>;
  get(id: string): Promise<T | undefined>;
  put(record: T): Promise<T>;
  delete(id: string): Promise<boolean>;
};

export type InsertableCollection<T extends { id: string }> = ControlPlaneRecordCollection<T> & {
  insert(record: T): Promise<boolean>;
};
export type ControlPlaneGitAssignmentCollection = ControlPlaneRecordCollection<GitAssignmentRecord> & {
  putIfRevision(record: GitAssignmentRecord, expectedRevision: number | undefined): Promise<boolean>;
};
export type ControlPlaneGitProvisioningCollection = ControlPlaneRecordCollection<GitProvisioningIntentRecord> & {
  insert(record: GitProvisioningIntentRecord): Promise<boolean>;
};
export type ControlPlaneGitAuditCollection = Pick<ControlPlaneRecordCollection<GitAuditRecord>, "list" | "get"> & {
  append(record: GitAuditRecord): Promise<void>;
};
export type ControlPlaneModelPendingNodeEditCollection = {
  list(): Promise<ModelPendingNodeEditRecord[]>;
  get(modelId: string, nodeId: string): Promise<ModelPendingNodeEditRecord | undefined>;
  put(record: ModelPendingNodeEditRecord): Promise<ModelPendingNodeEditRecord>;
  delete(modelId: string, nodeId: string): Promise<boolean>;
  deleteIfCiphertext(modelId: string, nodeId: string, patchCiphertext: string): Promise<boolean>;
  deleteForNode(nodeId: string): Promise<number>;
};
export type ControlPlaneIdentityCollection = ControlPlaneRecordCollection<LoginIdentityRecord> & {
  findByLoginName(normalizedLoginName: string): Promise<LoginIdentityRecord | undefined>;
  findByProviderSubject(providerId: string, subject: string): Promise<LoginIdentityRecord | undefined>;
  listByUser(userId: string): Promise<LoginIdentityRecord[]>;
  existsForProvider(providerId: string): Promise<boolean>;
};
export type ControlPlaneGrantCollection = {
  list(): Promise<UserAccessGrantRecord[]>;
  get(userId: string): Promise<UserAccessGrantRecord | undefined>;
  listByRole(roleId: string): Promise<UserAccessGrantRecord[]>;
  put(record: UserAccessGrantRecord): Promise<UserAccessGrantRecord>;
  delete(userId: string): Promise<boolean>;
};
export type ControlPlaneSessionCollection = ControlPlaneRecordCollection<UserSessionRecord> & {
  listByUser(userId: string): Promise<UserSessionRecord[]>;
};
export type ControlPlaneApprovalCollection = ControlPlaneRecordCollection<ExternalIdentityApprovalRecord> & {
  findActivePending(providerId: string, subject: string, now: string): Promise<ExternalIdentityApprovalRecord | undefined>;
  hasActivePendingForProvider(providerId: string, now: string): Promise<boolean>;
};

export type ControlPlaneCloudDeviceTrustRepository = {
  findActivePin(context: CloudDeviceAccessContext): Promise<CloudDevicePinRecord | undefined>;
  getPin(id: string): Promise<CloudDevicePinRecord | undefined>;
  listPins(bindingId: string): Promise<CloudDevicePinRecord[]>;
  putPin(record: CloudDevicePinRecord): Promise<CloudDevicePinRecord>;
  putPinIfStatus(record: CloudDevicePinRecord, expectedStatus: CloudDevicePinRecord["status"], expectedRevision?: number): Promise<boolean>;
  findPendingRequest(context: CloudDeviceAccessContext): Promise<CloudDeviceTrustRequestRecord | undefined>;
  getRequest(id: string): Promise<CloudDeviceTrustRequestRecord | undefined>;
  latestRequest(context: CloudDeviceAccessContext): Promise<CloudDeviceTrustRequestRecord | undefined>;
  listRequests(bindingId: string): Promise<CloudDeviceTrustRequestRecord[]>;
  putRequest(record: CloudDeviceTrustRequestRecord): Promise<CloudDeviceTrustRequestRecord>;
  putRequestIfStatus(record: CloudDeviceTrustRequestRecord, expectedStatus: CloudDeviceTrustRequestRecord["status"], expectedRevision?: number): Promise<boolean>;
  listAudit(bindingId: string, limit?: number): Promise<CloudDeviceTrustAuditRecord[]>;
  appendAudit(record: CloudDeviceTrustAuditRecord): Promise<void>;
  getRevision(bindingId: string): Promise<number>;
  advanceRevision(bindingId: string, minimum: number): Promise<number>;
};

export type ControlPlaneThctlInstanceApprovalCollection = {
  list(): Promise<ThctlInstanceApprovalRecord[]>;
  get(instanceId: string): Promise<ThctlInstanceApprovalRecord | undefined>;
  put(record: ThctlInstanceApprovalRecord): Promise<ThctlInstanceApprovalRecord>;
  delete(instanceId: string): Promise<boolean>;
  deleteForUser(userId: string): Promise<number>;
};

export type ControlPlaneTriggerCatalogSyncResult = {
  applied: boolean;
  revision: number;
};

export type ControlPlaneTriggerCatalogDeleteResult = {
  deleted: boolean;
  revision: number;
};

export type ControlPlaneTriggerCatalogTemplateChangeResult = {
  changed: boolean;
  revision: number;
};

export type ControlPlaneTriggerPresenceChange =
  | { kind: "directory"; activeSessionIds: readonly string[] }
  | { kind: "session"; sessionId: string; active: boolean };

export type ControlPlaneTriggerCatalogRepository = {
  getRevision(): Promise<number>;
  listTemplateMembers(): Promise<TriggerTemplateMemberRecord[]>;
  listTemplateSnapshots(): Promise<TriggerTemplateSnapshotRecord[]>;
  listPresence(): Promise<TriggerSessionPresenceRecord[]>;
  listChangesSince(revision: number): Promise<TriggerCatalogChangeRecord[]>;
  putTemplateSnapshot(template: TriggerTemplate): Promise<TriggerTemplateSnapshotRecord>;
  recordTemplateChange(templateId: string): Promise<ControlPlaneTriggerCatalogTemplateChangeResult>;
  syncInstanceSnapshot(instanceId: string, snapshot: SessionTriggerMemberDirectorySnapshot): Promise<ControlPlaneTriggerCatalogSyncResult>;
  syncInstancePresence(instanceId: string, change: ControlPlaneTriggerPresenceChange, instanceRevision: number): Promise<ControlPlaneTriggerCatalogSyncResult>;
  deleteInstance(instanceId: string): Promise<ControlPlaneTriggerCatalogDeleteResult>;
};

export type ControlPlaneThMiniAppCatalogSourceResult = {
  source: ThMiniAppCatalogSourceRecord;
  changed: boolean;
  revision: number;
};

export type ControlPlaneThMiniAppCatalogDeleteResult = {
  deleted: boolean;
  revision: number;
};

export type ControlPlaneThMiniAppCatalogRepository = {
  getRevision(): Promise<number>;
  listSources(): Promise<ThMiniAppCatalogSourceRecord[]>;
  getSource(id: string): Promise<ThMiniAppCatalogSourceRecord | undefined>;
  listSnapshots(): Promise<ThMiniAppCatalogSnapshotRecord[]>;
  ensureOfficialSource(source: ThMiniAppCatalogSourceRecord): Promise<ControlPlaneThMiniAppCatalogSourceResult>;
  addSource(source: ThMiniAppCatalogSourceRecord, document?: import("@task-handoff/protocol/th-mini-app-catalog").ThMiniAppCatalogDocument): Promise<ControlPlaneThMiniAppCatalogSourceResult>;
  updateSourceEnabled(id: string, enabled: boolean, updatedAt: string): Promise<ControlPlaneThMiniAppCatalogSourceResult>;
  putSourceSnapshot(sourceId: string, document: import("@task-handoff/protocol/th-mini-app-catalog").ThMiniAppCatalogDocument, fetchedAt: string): Promise<ControlPlaneThMiniAppCatalogSourceResult>;
  recordSourceRefreshFailure(sourceId: string, message: string, attemptedAt: string): Promise<ControlPlaneThMiniAppCatalogSourceResult>;
  removeSource(id: string): Promise<ControlPlaneThMiniAppCatalogDeleteResult>;
};

export type ControlPlaneTriggerTemplateCollection = ControlPlaneRecordCollection<ControlPlaneTriggerTemplateRecord>;

export type NotificationReadRepository = {
  preferences(userId: string): Promise<PreferenceHistory>;
  updatePreferences(userId: string, input: NotificationPreferencesMutation, through?: SourceRevisions): Promise<NotificationPreferences>;
  hasLegacy(scope: NotificationReadScope): Promise<boolean>;
  sparseSources(nodeId?: string): Promise<Omit<NotificationReadScope, "userId">[]>;
  prune(source: Omit<NotificationReadScope, "userId">, expiredThrough: number): Promise<void>;
  resolve(scope: NotificationReadScope, input: {
    expiredThrough: number; mark?: { revision: number; all: boolean }; legacy?: ReadonlyMap<string, number>;
  }): Promise<{ through: number; sparse: Set<number>; readRevision: number; changed: boolean }>;
};

export type ControlPlaneDatabaseRepository = {
  readonly dialect: "sqlite" | "postgresql";
  readonly users: ControlPlaneRecordCollection<UserAccountRecord>;
  readonly identities: ControlPlaneIdentityCollection;
  readonly roles: ControlPlaneRecordCollection<RoleDefinitionRecord>;
  readonly grants: ControlPlaneGrantCollection;
  readonly sessions: ControlPlaneSessionCollection;
  readonly providers: ControlPlaneRecordCollection<IdentityProviderRecord>;
  readonly approvals: ControlPlaneApprovalCollection;
  readonly audit: InsertableCollection<UserAuditRecord>;
  readonly nodes: InsertableCollection<NodeConfigRecord>;
  readonly pairingRevocations: ControlPlaneRecordCollection<PairingRevokeRecord>;
  readonly models: ControlPlaneRecordCollection<ModelRecord>;
  readonly modelPendingNodeEdits: ControlPlaneModelPendingNodeEditCollection;
  readonly chatBridges: ControlPlaneRecordCollection<ChatBridgeRecord>;
  readonly chatSessions: ControlPlaneRecordCollection<ChatSessionRecord>;
  readonly gitCredentials: ControlPlaneRecordCollection<GitCredentialRecord>;
  readonly gitAssignments: ControlPlaneGitAssignmentCollection;
  readonly gitProvisioningIntents: ControlPlaneGitProvisioningCollection;
  readonly gitAudit: ControlPlaneGitAuditCollection;
  readonly cloudDeviceTrust: ControlPlaneCloudDeviceTrustRepository;
  readonly thctlInstanceApprovals: ControlPlaneThctlInstanceApprovalCollection;
  readonly triggerTemplates: ControlPlaneTriggerTemplateCollection;
  readonly triggerCatalog: ControlPlaneTriggerCatalogRepository;
  readonly thMiniAppCatalog: ControlPlaneThMiniAppCatalogRepository;
  readonly desktopTurn: DesktopTurnRepository;
  readonly notificationReads: NotificationReadRepository;
  readonly notificationPush: import("../../auth/database/notification-push.ts").NotificationPushRepository;
  readonly browserPolicy: {
    get(): Promise<unknown>;
    put(value: import("@task-handoff/protocol/embedded-browser-control").BrowserAutomationPolicy): Promise<void>;
  };
  metadata(): Promise<ControlPlaneUserStoreMetadata>;
  putMetadata(metadata: ControlPlaneUserStoreMetadata): Promise<void>;
  migration(id: string): Promise<ControlPlaneMigrationLedgerRecord | undefined>;
  putMigration(record: ControlPlaneMigrationLedgerRecord): Promise<void>;
  transaction<T>(operation: (repository: ControlPlaneDatabaseRepository) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

// Compatibility for v0.0.28: auth consumers retain their former type name.
export type ControlPlaneUserRepository = ControlPlaneDatabaseRepository;

export const userRecordSchemas = {
  users: UserAccountRecordSchema, identities: LoginIdentityRecordSchema, roles: RoleDefinitionRecordSchema,
  grants: UserAccessGrantRecordSchema, sessions: UserSessionRecordSchema, providers: IdentityProviderRecordSchema,
  approvals: ExternalIdentityApprovalRecordSchema, audit: UserAuditRecordSchema,
} as const satisfies Record<string, z.ZodType>;

export { p0RecordSchemas, databaseStartupError };
export function rowForDatabase(record: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, value === undefined ? null : value]));
}
export function cloudDevicePinRowForDatabase(record: CloudDevicePinRecord) {
  return rowForDatabase({
    ...record,
    shareGrantId: record.shareGrantId ?? null,
    shareRevision: record.shareRevision ?? null,
    clientVersion: record.clientVersion ?? null,
    label: record.label ?? null,
    revokedAt: record.revokedAt ?? null,
    revokeReason: record.revokeReason ?? null,
  });
}
export function cloudDeviceTrustRequestRowForDatabase(record: CloudDeviceTrustRequestRecord) {
  return rowForDatabase({
    ...record,
    shareGrantId: record.shareGrantId ?? null,
    shareRevision: record.shareRevision ?? null,
    clientVersion: record.clientVersion ?? null,
    decidedAt: record.decidedAt ?? null,
    decidedByActorType: record.decidedByActorType ?? null,
    decidedByActorId: record.decidedByActorId ?? null,
    decidedRoleId: record.decidedRoleId ?? null,
    decisionReason: record.decisionReason ?? null,
    approvedPinId: record.approvedPinId ?? null,
  });
}
export function recordFromDatabase<T>(schema: z.ZodType<T>, row: Record<string, unknown>): T {
  return schema.parse(Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)));
}

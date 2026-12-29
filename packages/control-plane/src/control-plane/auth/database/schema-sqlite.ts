import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { TriggerAction, TriggerPolicy, TriggerSourceV2 } from "@task-handoff/protocol/triggers";

const timestamps = {
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
};

export const metadata = sqliteTable("cp_metadata", {
  key: text("key").primaryKey(),
  value: text("value", { mode: "json" }).notNull(),
});

export const users = sqliteTable("cp_users", {
  id: text("id").primaryKey(),
  displayName: text("display_name").notNull(),
  status: text("status", { enum: ["active", "disabled", "archived"] }).notNull(),
  lastLoginAt: text("last_login_at"),
  archivedAt: text("archived_at"),
  ...timestamps,
});

export const identities = sqliteTable("cp_login_identities", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["local-password", "oidc", "oauth"] }).notNull(),
  normalizedLoginName: text("normalized_login_name"),
  passwordHash: text("password_hash"),
  requiresPasswordChange: integer("requires_password_change", { mode: "boolean" }),
  providerId: text("provider_id"),
  subject: text("subject"),
  verifiedEmail: text("verified_email"),
  lastUsedAt: text("last_used_at"),
  ...timestamps,
}, (table) => [
  uniqueIndex("cp_login_identities_login_name_uq").on(table.normalizedLoginName),
  uniqueIndex("cp_login_identities_provider_subject_uq").on(table.providerId, table.subject),
  index("cp_login_identities_user_idx").on(table.userId),
]);

export const roles = sqliteTable("cp_roles", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  system: integer("system", { mode: "boolean" }).notNull(),
  status: text("status", { enum: ["active", "archived"] }).notNull(),
  permissionIds: text("permission_ids", { mode: "json" }).$type<string[]>().notNull(),
  ...timestamps,
}, (table) => [
  uniqueIndex("cp_roles_active_name_uq").on(sql`lower(${table.name})`).where(sql`${table.status} = 'active'`),
]);

export const grants = sqliteTable("cp_user_access_grants", {
  userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  nodeScope: text("node_scope", { mode: "json" }).$type<{ kind: "all" } | { kind: "selected"; nodeIds: string[] }>().notNull(),
  instanceScope: text("instance_scope", { mode: "json" }).$type<{ kind: "inherit-node-scope" } | { kind: "selected"; instanceIds: string[] }>().notNull(),
  authorizationRevision: integer("authorization_revision").notNull(),
  ...timestamps,
});

export const userRoles = sqliteTable("cp_user_roles", {
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  roleId: text("role_id").notNull().references(() => roles.id, { onDelete: "restrict" }),
}, (table) => [
  primaryKey({ columns: [table.userId, table.roleId] }),
  index("cp_user_roles_role_idx").on(table.roleId),
]);

export const sessions = sqliteTable("cp_user_sessions", {
  id: text("id").primaryKey(),
  identityId: text("identity_id").notNull().references(() => identities.id, { onDelete: "cascade" }),
  authorizationRevision: integer("authorization_revision").notNull(),
  tokenHash: text("token_hash").notNull(),
  expiresAt: text("expires_at").notNull(),
  lastSeenAt: text("last_seen_at"),
  clientType: text("client_type", { enum: ["web", "mobile", "cli"] }).notNull(),
  device: text("device", { mode: "json" }).$type<{ id: string; name: string; platform: "ios" | "android"; appVersion?: string }>(),
  clientInfo: text("client_info", { mode: "json" }).$type<{ name: string; platform: "darwin" | "linux" | "win32"; version?: string }>(),
  ...timestamps,
}, (table) => [
  uniqueIndex("cp_user_sessions_token_hash_uq").on(table.tokenHash),
  index("cp_user_sessions_identity_idx").on(table.identityId),
  index("cp_user_sessions_expiry_idx").on(table.expiresAt),
]);

export const providers = sqliteTable("cp_identity_providers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["oidc", "github"] }).notNull(),
  status: text("status", { enum: ["enabled", "disabled"] }).notNull(),
  loginPolicy: text("login_policy", { enum: ["existing-only", "admin-approved-create"] }).notNull(),
  issuer: text("issuer"),
  clientId: text("client_id").notNull(),
  clientSecretCiphertext: text("client_secret_ciphertext").notNull(),
  callbackUrl: text("callback_url").notNull(),
  ...timestamps,
});

export const approvals = sqliteTable("cp_external_identity_approvals", {
  id: text("id").primaryKey(),
  providerId: text("provider_id").notNull().references(() => providers.id, { onDelete: "cascade" }),
  subject: text("subject").notNull(),
  verifiedEmail: text("verified_email"),
  displayName: text("display_name"),
  status: text("status", { enum: ["pending", "approved", "rejected", "expired"] }).notNull(),
  expiresAt: text("expires_at").notNull(),
  decidedAt: text("decided_at"),
  decidedByUserId: text("decided_by_user_id").references(() => users.id),
  ...timestamps,
}, (table) => [index("cp_external_identity_approvals_lookup_idx").on(table.providerId, table.subject, table.status)]);

export const audit = sqliteTable("cp_user_audit", {
  id: text("id").primaryKey(),
  action: text("action").notNull(),
  actorUserId: text("actor_user_id"),
  targetType: text("target_type").notNull(),
  targetId: text("target_id"),
  details: text("details", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [index("cp_user_audit_created_idx").on(table.createdAt)]);

export const migrationLedger = sqliteTable("cp_migration_ledger", {
  id: text("id").primaryKey(),
  checksum: text("checksum").notNull(),
  appliedAt: text("applied_at").notNull(),
  details: text("details", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
});

export const nodes = sqliteTable("cp_nodes", {
  id: text("id").primaryKey(), name: text("name").notNull(), connectionMode: text("connection_mode").notNull(),
  connectionPath: text("connection_path", { mode: "json" }).notNull(), connectionEnabled: integer("connection_enabled", { mode: "boolean" }).notNull(),
  authMode: text("auth_mode").notNull(), authKeyId: text("auth_key_id"), authSecretCiphertext: text("auth_secret_ciphertext"),
  authPairedAt: text("auth_paired_at"), authPairingStatus: text("auth_pairing_status"), endpoint: text("endpoint"),
  controlEndpoint: text("control_endpoint"), containerEndpoint: text("container_endpoint"), publicWebBase: text("public_web_base"),
  labels: text("labels", { mode: "json" }).$type<Record<string, string>>().notNull(), ...timestamps,
});

export const pairingRevocations = sqliteTable("cp_node_pairing_revocations", {
  id: text("id").primaryKey(), endpoint: text("endpoint").notNull(), nodeId: text("node_id").notNull(), keyId: text("key_id").notNull(),
  secretCiphertext: text("secret_ciphertext").notNull(), pairedAt: text("paired_at").notNull(),
  phase: text("phase").notNull().default("pending-compensation"), ...timestamps,
}, (table) => [index("cp_node_pairing_revocations_node_idx").on(table.nodeId)]);

export const models = sqliteTable("cp_models", {
  id: text("id").primaryKey(), name: text("name").notNull(), endpoint: text("endpoint").notNull(), keyCiphertext: text("key_ciphertext").notNull(),
  model: text("model").notNull(), modelNames: text("model_names", { mode: "json" }).$type<Array<{ name: string; upstreamName?: string; order: number }>>().notNull(),
  mappings: text("mappings", { mode: "json" }).$type<Array<{ name: string; upstreamName: string; order: number }>>().notNull(),
  capabilities: text("capabilities", { mode: "json" }).$type<{ image: boolean }>().notNull().default({ image: false }),
  protocols: text("protocols", { mode: "json" }).$type<string[]>().notNull(), app: text("app").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull(), order: integer("display_order").notNull(),
  labels: text("labels", { mode: "json" }).$type<Record<string, string>>().notNull(), ...timestamps,
}, (table) => [index("cp_models_order_idx").on(table.order, table.name, table.id)]);

export const modelPendingNodeEdits = sqliteTable("cp_model_pending_node_edits", {
  id: text("id").primaryKey(), modelId: text("model_id").notNull(), nodeId: text("node_id").notNull(),
  patchCiphertext: text("patch_ciphertext").notNull(), updatedAt: text("updated_at").notNull(),
}, (table) => [
  uniqueIndex("cp_model_pending_node_edits_identity_uq").on(table.modelId, table.nodeId),
  index("cp_model_pending_node_edits_node_idx").on(table.nodeId),
]);

export const chatBridges = sqliteTable("cp_chat_bridges", {
  id: text("id").primaryKey(), channel: text("channel").notNull(), name: text("name").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull(), credentialCiphertext: text("credential_ciphertext"),
  credentialMetadata: text("credential_metadata", { mode: "json" }).$type<{ tokenSet: boolean; clientSecretSet: boolean; appSecretSet: boolean }>().notNull().default({ tokenSet: false, clientSecretSet: false, appSecretSet: false }),
  defaultChatId: text("default_chat_id"), allowedUserIds: text("allowed_user_ids", { mode: "json" }).$type<string[]>().notNull(),
  pollIntervalMs: integer("poll_interval_ms").notNull(), settings: text("settings", { mode: "json" }).$type<Record<string, unknown>>().notNull(), ...timestamps,
});

export const chatSessions = sqliteTable("cp_chat_session_bindings", {
  id: text("id").primaryKey(), routeScope: text("route_scope").notNull(), channel: text("channel").notNull(),
  bridgeId: text("bridge_id").references(() => chatBridges.id, { onDelete: "cascade" }), chatSessionId: text("chat_session_id").notNull(),
  userId: text("user_id"), activeProjectId: text("active_project_id"), activeInstanceId: text("active_instance_id"),
  activeAiSessionId: text("active_ai_session_id"), lastUsedAt: text("last_used_at").notNull(), ...timestamps,
}, (table) => [
  uniqueIndex("cp_chat_session_bindings_route_uq").on(table.channel, table.routeScope, table.chatSessionId),
  index("cp_chat_session_bindings_bridge_idx").on(table.bridgeId),
]);

export const gitCredentials = sqliteTable("cp_git_credentials", {
  id: text("id").primaryKey(), name: text("name").notNull(), kind: text("kind").notNull(),
  scope: text("scope", { mode: "json" }).notNull(), status: text("status").notNull(), revision: integer("revision").notNull(),
  secretCiphertext: text("secret_ciphertext").notNull(), ...timestamps,
});

export const gitAssignments = sqliteTable("cp_git_credential_assignments", {
  id: text("id").primaryKey(), instanceId: text("instance_id").notNull(),
  credentialId: text("credential_id").notNull().references(() => gitCredentials.id, { onDelete: "restrict" }),
  credentialRevision: integer("credential_revision").notNull(), assignmentRevision: integer("assignment_revision").notNull(),
  status: text("status").notNull(), authorizedAt: text("authorized_at").notNull(), ...timestamps,
}, (table) => [
  uniqueIndex("cp_git_credential_assignments_identity_uq").on(table.instanceId, table.credentialId),
  index("cp_git_credential_assignments_credential_idx").on(table.credentialId, table.status),
]);

export const gitProvisioningIntents = sqliteTable("cp_git_provisioning_intents", {
  id: text("id").primaryKey(), instanceId: text("instance_id").notNull(),
  credentialId: text("credential_id").notNull().references(() => gitCredentials.id, { onDelete: "restrict" }),
  operationId: text("operation_id").notNull(), inputDigest: text("input_digest").notNull(), remoteUrl: text("remote_url").notNull(),
  ref: text("ref", { mode: "json" }).notNull(), clone: text("clone", { mode: "json" }).notNull(), ...timestamps,
}, (table) => [
  uniqueIndex("cp_git_provisioning_intents_operation_uq").on(table.instanceId, table.operationId),
  index("cp_git_provisioning_intents_credential_idx").on(table.credentialId),
]);

export const gitAudit = sqliteTable("cp_git_audit", {
  id: text("id").primaryKey(), action: text("action").notNull(), credentialId: text("credential_id").notNull(),
  instanceId: text("instance_id"), credentialRevision: integer("credential_revision"), assignmentRevision: integer("assignment_revision"),
  ...timestamps,
}, (table) => [index("cp_git_audit_created_idx").on(table.createdAt)]);

export const cloudDevicePins = sqliteTable("cp_cloud_device_pins", {
  id: text("id").primaryKey(), bindingId: text("binding_id").notNull(), accountId: text("account_id").notNull(),
  ownerAccountId: text("owner_account_id").notNull(), accessMode: text("access_mode", { enum: ["owner", "shared"] }).notNull(),
  shareGrantId: text("share_grant_id"), shareRevision: integer("share_revision"), cloudAccessRoleId: text("cloud_access_role_id").notNull(),
  devicePublicKey: text("device_public_key").notNull(), reportedName: text("reported_name").notNull(), clientKind: text("client_kind").notNull(),
  clientPlatform: text("client_platform").notNull(), clientVersion: text("client_version"),
  status: text("status", { enum: ["active", "revoked"] }).notNull(), label: text("label"),
  approvedByActorType: text("approved_by_actor_type", { enum: ["user", "cloud-account", "system"] }).notNull(),
  approvedByActorId: text("approved_by_actor_id").notNull(), approvedAt: text("approved_at").notNull(), lastSeenAt: text("last_seen_at").notNull(),
  revokedAt: text("revoked_at"), revokeReason: text("revoke_reason"), authorizationRevision: integer("authorization_revision").notNull(),
  revision: integer("revision").notNull(),
  ...timestamps,
}, (table) => [
  uniqueIndex("cp_cloud_device_pins_active_context_uq").on(
    table.bindingId, table.accountId, table.ownerAccountId, table.accessMode,
    sql`coalesce(${table.shareGrantId}, '')`, table.cloudAccessRoleId, table.devicePublicKey,
  ).where(sql`${table.status} = 'active'`),
  index("cp_cloud_device_pins_binding_idx").on(table.bindingId, table.status),
  index("cp_cloud_device_pins_device_idx").on(table.devicePublicKey),
]);

export const cloudDeviceTrustRequests = sqliteTable("cp_cloud_device_trust_requests", {
  id: text("id").primaryKey(), bindingId: text("binding_id").notNull(), accountId: text("account_id").notNull(),
  ownerAccountId: text("owner_account_id").notNull(), accessMode: text("access_mode", { enum: ["owner", "shared"] }).notNull(),
  shareGrantId: text("share_grant_id"), shareRevision: integer("share_revision"), cloudAccessRoleId: text("cloud_access_role_id").notNull(),
  devicePublicKey: text("device_public_key").notNull(), reportedName: text("reported_name").notNull(), clientKind: text("client_kind").notNull(),
  clientPlatform: text("client_platform").notNull(), clientVersion: text("client_version"),
  status: text("status", { enum: ["pending", "approved", "rejected", "expired"] }).notNull(),
  reason: text("reason", { enum: ["first-seen", "role-changed", "share-role-changed"] }).notNull(),
  requestedAt: text("requested_at").notNull(), lastSeenAt: text("last_seen_at").notNull(), expiresAt: text("expires_at").notNull(),
  decidedAt: text("decided_at"), decidedByActorType: text("decided_by_actor_type", { enum: ["user", "cloud-account", "system"] }),
  decidedByActorId: text("decided_by_actor_id"), decidedRoleId: text("decided_role_id").references(() => roles.id, { onDelete: "restrict" }),
  decisionReason: text("decision_reason"), approvedPinId: text("approved_pin_id").references(() => cloudDevicePins.id, { onDelete: "set null" }),
  revision: integer("revision").notNull(),
  ...timestamps,
}, (table) => [
  uniqueIndex("cp_cloud_device_trust_requests_pending_context_uq").on(
    table.bindingId, table.accountId, table.ownerAccountId, table.accessMode,
    sql`coalesce(${table.shareGrantId}, '')`, table.cloudAccessRoleId, table.devicePublicKey,
  ).where(sql`${table.status} = 'pending'`),
  index("cp_cloud_device_trust_requests_pending_idx").on(table.bindingId, table.status, table.expiresAt),
  index("cp_cloud_device_trust_requests_device_idx").on(table.devicePublicKey),
]);

export const cloudDeviceTrustAudit = sqliteTable("cp_cloud_device_trust_audit", {
  id: text("id").primaryKey(), action: text("action").notNull(), bindingId: text("binding_id").notNull(),
  requestId: text("request_id"), pinId: text("pin_id"), accountId: text("account_id").notNull(),
  devicePublicKey: text("device_public_key").notNull(), deviceFingerprint: text("device_fingerprint").notNull(),
  actorType: text("actor_type", { enum: ["user", "cloud-account", "system"] }).notNull(), actorId: text("actor_id").notNull(),
  actorRoleId: text("actor_role_id"), reason: text("reason"), details: text("details", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("cp_cloud_device_trust_audit_created_idx").on(table.createdAt),
  index("cp_cloud_device_trust_audit_binding_idx").on(table.bindingId, table.createdAt),
]);

// Snapshot/event revisions must survive process restarts. This cursor is
// deliberately separate from record revisions, which only guard one request/pin.
export const cloudDeviceTrustRevisions = sqliteTable("cp_cloud_device_trust_revisions", {
  bindingId: text("binding_id").primaryKey(),
  revision: integer("revision").notNull(),
});

export const thctlInstanceApprovals = sqliteTable("cp_thctl_instance_approvals", {
  instanceId: text("instance_id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  identityId: text("identity_id").references(() => identities.id, { onDelete: "cascade" }),
  devicePinId: text("device_pin_id").references(() => cloudDevicePins.id, { onDelete: "cascade" }),
  deviceSessionId: text("device_session_id"),
  approvedAt: text("approved_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  index("cp_thctl_instance_approvals_user_idx").on(table.userId),
]);

export const triggerTemplateMembers = sqliteTable("cp_trigger_template_members", {
  instanceId: text("instance_id").notNull(),
  sessionId: text("session_id").notNull(),
  sessionTriggerId: text("session_trigger_id").notNull(),
  templateId: text("template_id").notNull(),
  definitionHash: text("definition_hash").notNull(),
  state: text("state").notNull(),
  lifecycle: text("lifecycle", { enum: ["template"] }).notNull(),
  target: text("target", { mode: "json" }).$type<{ type: "ai-session"; aiSessionId: string }>().notNull(),
  instanceRevision: integer("instance_revision").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  primaryKey({ columns: [table.instanceId, table.sessionId, table.sessionTriggerId] }),
  index("cp_trigger_template_members_template_idx").on(table.templateId),
  index("cp_trigger_template_members_instance_idx").on(table.instanceId),
]);

export const sessionTriggerPresence = sqliteTable("cp_session_trigger_presence", {
  instanceId: text("instance_id").notNull(),
  sessionId: text("session_id").notNull(),
  active: integer("active", { mode: "boolean" }).notNull(),
  instanceRevision: integer("instance_revision").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  primaryKey({ columns: [table.instanceId, table.sessionId] }),
  index("cp_session_trigger_presence_instance_idx").on(table.instanceId),
]);

export const activityGrants = sqliteTable("cp_activity_grants", {
  installationId: text("installation_id").primaryKey(), revision: integer("revision").notNull().unique(),
  principal: text("principal").notNull(), authorityId: text("authority_id").notNull(), origin: text("origin").notNull(),
  grantJson: text("grant_json").notNull(), targetJson: text("target_json").notNull(),
});

export const notificationGrants = sqliteTable("cp_notification_grants", {
  installationId: text("installation_id").primaryKey(), revision: integer("revision").notNull().unique(),
  principal: text("principal").notNull(), authorityId: text("authority_id").notNull(), origin: text("origin").notNull(),
  grantJson: text("grant_json").notNull(), sequence: integer("sequence").notNull(), activatedAt: text("activated_at").notNull(),
});

export const notificationRevisions = sqliteTable("cp_notification_revisions", {
  name: text("name").primaryKey(), revision: integer("revision").notNull(),
});

export const notificationOutbox = sqliteTable("cp_notification_outbox", {
  grantRevision: integer("grant_revision").notNull().references(() => notificationGrants.revision, { onDelete: "cascade" }),
  notificationId: text("notification_id").notNull(), nodeId: text("node_id").notNull(), instanceId: text("instance_id").notNull(),
  revision: integer("revision").notNull(), dueAt: text("due_at").notNull(), expiresAt: text("expires_at").notNull(),
  attempts: integer("attempts").notNull(),
}, (table) => [primaryKey({ columns: [table.grantRevision, table.notificationId] }), index("cp_notification_due").on(table.dueAt)]);

export const notificationReadCursors = sqliteTable("cp_notification_read_cursors", {
  userId: text("user_id").notNull(), nodeId: text("node_id").notNull(), instanceId: text("instance_id").notNull(),
  throughRevision: integer("through_revision").notNull(),
}, (table) => [primaryKey({ columns: [table.userId, table.nodeId, table.instanceId] })]);

export const notificationSparseReads = sqliteTable("cp_notification_sparse_reads", {
  userId: text("user_id").notNull(), nodeId: text("node_id").notNull(), instanceId: text("instance_id").notNull(),
  revision: integer("revision").notNull(),
}, (table) => [primaryKey({ columns: [table.userId, table.nodeId, table.instanceId, table.revision] }),
  index("cp_notification_sparse_expiry").on(table.nodeId, table.instanceId, table.revision)]);

export const notificationPreferences = sqliteTable("cp_notification_preferences", {
  throughJson: text("through_json").notNull(),
  userId: text("user_id").notNull(), revision: integer("revision").notNull(), effectiveAt: text("effective_at").notNull(),
  sessionCompletion: integer("session_completion", { mode: "boolean" }).notNull(), agent: integer("agent", { mode: "boolean" }).notNull(),
}, (table) => [primaryKey({ columns: [table.userId, table.revision] })]);

export const notificationReads = sqliteTable("cp_notification_reads", {
  userId: text("user_id").notNull(),
  nodeId: text("node_id").notNull(),
  instanceId: text("instance_id").notNull(),
  notificationId: text("notification_id").notNull(),
}, (table) => [primaryKey({ columns: [table.userId, table.nodeId, table.instanceId, table.notificationId] })]);

export const triggerInstanceCatalogRevisions = sqliteTable("cp_trigger_instance_catalog_revisions", {
  instanceId: text("instance_id").primaryKey(),
  revision: integer("revision").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const triggerCatalogRevisions = sqliteTable("cp_trigger_catalog_revisions", {
  scope: text("scope").primaryKey(),
  revision: integer("revision").notNull(),
});

export const triggerTemplateSnapshots = sqliteTable("cp_trigger_template_snapshots", {
  templateId: text("template_id").primaryKey(),
  template: text("template", { mode: "json" }).notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const triggerTemplates = sqliteTable("cp_trigger_templates", {
  id: text("id").primaryKey(),
  configHash: text("config_hash").notNull(),
  name: text("name").notNull(),
  description: text("description"),
  source: text("source", { mode: "json" }).$type<TriggerSourceV2>().notNull(),
  action: text("action", { mode: "json" }).$type<TriggerAction>().notNull(),
  policy: text("policy", { mode: "json" }).$type<TriggerPolicy>().notNull(),
  ...timestamps,
}, (table) => [
  index("cp_trigger_templates_config_hash_idx").on(table.configHash),
]);

export const triggerCatalogChanges = sqliteTable("cp_trigger_catalog_changes", {
  revision: integer("revision").notNull(),
  sequence: integer("sequence").notNull(),
  kind: text("kind").notNull(),
  action: text("action").notNull(),
  templateId: text("template_id"),
  instanceId: text("instance_id").notNull(),
  sessionId: text("session_id").notNull(),
  sessionTriggerId: text("session_trigger_id"),
  createdAt: text("created_at").notNull(),
}, (table) => [
  primaryKey({ columns: [table.revision, table.sequence] }),
  index("cp_trigger_catalog_changes_revision_idx").on(table.revision),
]);

export const thMiniAppCatalogSources = sqliteTable("cp_th_mini_app_catalog_sources", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  url: text("url").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull(),
  status: text("status").notNull(),
  lastAttemptAt: text("last_attempt_at"),
  lastSuccessAt: text("last_success_at"),
  lastError: text("last_error"),
  ...timestamps,
}, (table) => [uniqueIndex("cp_th_mini_app_catalog_sources_url_uq").on(table.url)]);

export const thMiniAppCatalogSnapshots = sqliteTable("cp_th_mini_app_catalog_snapshots", {
  sourceId: text("source_id").primaryKey().references(() => thMiniAppCatalogSources.id, { onDelete: "cascade" }),
  document: text("document_json", { mode: "json" }).notNull(),
  fetchedAt: text("fetched_at").notNull(),
});

export const thMiniAppCatalogRevisions = sqliteTable("cp_th_mini_app_catalog_revisions", {
  scope: text("scope").primaryKey(),
  revision: integer("revision").notNull(),
});

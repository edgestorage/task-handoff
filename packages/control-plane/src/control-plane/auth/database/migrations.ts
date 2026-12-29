import { controlPlaneDatabaseMigration as migration } from "../../persistence/database/migrations.ts";
export type { ControlPlaneDatabaseMigration } from "../../persistence/database/migrations.ts";

const sqliteInitial = `
CREATE TABLE cp_metadata (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
CREATE TABLE cp_users (
  id TEXT PRIMARY KEY NOT NULL, display_name TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('active','disabled','archived')),
  last_login_at TEXT, archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE cp_login_identities (
  id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL REFERENCES cp_users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('local-password','oidc','oauth')), normalized_login_name TEXT, password_hash TEXT,
  requires_password_change INTEGER, provider_id TEXT, subject TEXT, verified_email TEXT, last_used_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX cp_login_identities_login_name_uq ON cp_login_identities(normalized_login_name);
CREATE UNIQUE INDEX cp_login_identities_provider_subject_uq ON cp_login_identities(provider_id, subject);
CREATE INDEX cp_login_identities_user_idx ON cp_login_identities(user_id);
CREATE TABLE cp_roles (
  id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, description TEXT, system INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('active','archived')), permission_ids TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX cp_roles_active_name_uq ON cp_roles(lower(name)) WHERE status = 'active';
CREATE TABLE cp_user_access_grants (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES cp_users(id) ON DELETE CASCADE,
  node_scope TEXT NOT NULL,
  instance_scope TEXT NOT NULL, authorization_revision INTEGER NOT NULL CHECK(authorization_revision > 0),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE cp_user_roles (
  user_id TEXT NOT NULL REFERENCES cp_users(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES cp_roles(id) ON DELETE RESTRICT,
  PRIMARY KEY (user_id, role_id)
);
CREATE INDEX cp_user_roles_role_idx ON cp_user_roles(role_id);
CREATE TABLE cp_user_sessions (
  id TEXT PRIMARY KEY NOT NULL, identity_id TEXT NOT NULL REFERENCES cp_login_identities(id) ON DELETE CASCADE,
  authorization_revision INTEGER NOT NULL,
  token_hash TEXT NOT NULL, expires_at TEXT NOT NULL, last_seen_at TEXT, client_type TEXT NOT NULL CHECK(client_type IN ('web','mobile')),
  device TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX cp_user_sessions_token_hash_uq ON cp_user_sessions(token_hash);
CREATE INDEX cp_user_sessions_identity_idx ON cp_user_sessions(identity_id);
CREATE INDEX cp_user_sessions_expiry_idx ON cp_user_sessions(expires_at);
CREATE TABLE cp_identity_providers (
  id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('oidc','github')),
  status TEXT NOT NULL CHECK(status IN ('enabled','disabled')), login_policy TEXT NOT NULL,
  issuer TEXT, client_id TEXT NOT NULL, client_secret_ciphertext TEXT NOT NULL, callback_url TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE cp_external_identity_approvals (
  id TEXT PRIMARY KEY NOT NULL, provider_id TEXT NOT NULL REFERENCES cp_identity_providers(id) ON DELETE CASCADE,
  subject TEXT NOT NULL, verified_email TEXT, display_name TEXT, status TEXT NOT NULL, expires_at TEXT NOT NULL,
  decided_at TEXT, decided_by_user_id TEXT REFERENCES cp_users(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX cp_external_identity_approvals_lookup_idx ON cp_external_identity_approvals(provider_id, subject, status);
CREATE TABLE cp_user_audit (
  id TEXT PRIMARY KEY NOT NULL, action TEXT NOT NULL, actor_user_id TEXT, target_type TEXT NOT NULL,
  target_id TEXT, details TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX cp_user_audit_created_idx ON cp_user_audit(created_at);
`;

const postgresqlInitial = `
CREATE TABLE cp_metadata (key TEXT PRIMARY KEY NOT NULL, value JSONB NOT NULL);
CREATE TABLE cp_users (
  id TEXT PRIMARY KEY NOT NULL, display_name TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('active','disabled','archived')),
  last_login_at TEXT, archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE cp_login_identities (
  id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL REFERENCES cp_users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('local-password','oidc','oauth')), normalized_login_name TEXT, password_hash TEXT,
  requires_password_change BOOLEAN, provider_id TEXT, subject TEXT, verified_email TEXT, last_used_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX cp_login_identities_login_name_uq ON cp_login_identities(normalized_login_name);
CREATE UNIQUE INDEX cp_login_identities_provider_subject_uq ON cp_login_identities(provider_id, subject);
CREATE INDEX cp_login_identities_user_idx ON cp_login_identities(user_id);
CREATE TABLE cp_roles (
  id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, description TEXT, system BOOLEAN NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('active','archived')), permission_ids JSONB NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX cp_roles_active_name_uq ON cp_roles(lower(name)) WHERE status = 'active';
CREATE TABLE cp_user_access_grants (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES cp_users(id) ON DELETE CASCADE,
  node_scope JSONB NOT NULL,
  instance_scope JSONB NOT NULL, authorization_revision INTEGER NOT NULL CHECK(authorization_revision > 0),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE cp_user_roles (
  user_id TEXT NOT NULL REFERENCES cp_users(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES cp_roles(id) ON DELETE RESTRICT,
  PRIMARY KEY (user_id, role_id)
);
CREATE INDEX cp_user_roles_role_idx ON cp_user_roles(role_id);
CREATE TABLE cp_user_sessions (
  id TEXT PRIMARY KEY NOT NULL, identity_id TEXT NOT NULL REFERENCES cp_login_identities(id) ON DELETE CASCADE,
  authorization_revision INTEGER NOT NULL,
  token_hash TEXT NOT NULL, expires_at TEXT NOT NULL, last_seen_at TEXT, client_type TEXT NOT NULL CHECK(client_type IN ('web','mobile')),
  device JSONB, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX cp_user_sessions_token_hash_uq ON cp_user_sessions(token_hash);
CREATE INDEX cp_user_sessions_identity_idx ON cp_user_sessions(identity_id);
CREATE INDEX cp_user_sessions_expiry_idx ON cp_user_sessions(expires_at);
CREATE TABLE cp_identity_providers (
  id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('oidc','github')),
  status TEXT NOT NULL CHECK(status IN ('enabled','disabled')), login_policy TEXT NOT NULL,
  issuer TEXT, client_id TEXT NOT NULL, client_secret_ciphertext TEXT NOT NULL, callback_url TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE cp_external_identity_approvals (
  id TEXT PRIMARY KEY NOT NULL, provider_id TEXT NOT NULL REFERENCES cp_identity_providers(id) ON DELETE CASCADE,
  subject TEXT NOT NULL, verified_email TEXT, display_name TEXT, status TEXT NOT NULL, expires_at TEXT NOT NULL,
  decided_at TEXT, decided_by_user_id TEXT REFERENCES cp_users(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX cp_external_identity_approvals_lookup_idx ON cp_external_identity_approvals(provider_id, subject, status);
CREATE TABLE cp_user_audit (
  id TEXT PRIMARY KEY NOT NULL, action TEXT NOT NULL, actor_user_id TEXT, target_type TEXT NOT NULL,
  target_id TEXT, details JSONB NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX cp_user_audit_created_idx ON cp_user_audit(created_at);
`;

const sqliteP0Persistence = `
CREATE TABLE cp_nodes (
  id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, connection_mode TEXT NOT NULL,
  connection_path TEXT NOT NULL, connection_enabled INTEGER NOT NULL,
  auth_mode TEXT NOT NULL, auth_key_id TEXT, auth_secret_ciphertext TEXT, auth_paired_at TEXT, auth_pairing_status TEXT,
  endpoint TEXT, control_endpoint TEXT, container_endpoint TEXT, public_web_base TEXT, labels TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE cp_node_pairing_revocations (
  id TEXT PRIMARY KEY NOT NULL, endpoint TEXT NOT NULL, node_id TEXT NOT NULL, key_id TEXT NOT NULL,
  secret_ciphertext TEXT NOT NULL, paired_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX cp_node_pairing_revocations_node_idx ON cp_node_pairing_revocations(node_id);
CREATE TABLE cp_models (
  id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, endpoint TEXT NOT NULL, key_ciphertext TEXT NOT NULL,
  model TEXT NOT NULL, model_names TEXT NOT NULL, protocols TEXT NOT NULL, app TEXT NOT NULL,
  enabled INTEGER NOT NULL, display_order INTEGER NOT NULL, labels TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX cp_models_order_idx ON cp_models(display_order, name, id);
CREATE TABLE cp_chat_bridges (
  id TEXT PRIMARY KEY NOT NULL, channel TEXT NOT NULL, name TEXT NOT NULL, enabled INTEGER NOT NULL,
  credential_ciphertext TEXT, default_chat_id TEXT, allowed_user_ids TEXT NOT NULL, poll_interval_ms INTEGER NOT NULL,
  settings TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE cp_chat_session_bindings (
  id TEXT PRIMARY KEY NOT NULL, route_scope TEXT NOT NULL, channel TEXT NOT NULL,
  bridge_id TEXT REFERENCES cp_chat_bridges(id) ON DELETE CASCADE, chat_session_id TEXT NOT NULL,
  user_id TEXT, active_project_id TEXT, active_instance_id TEXT, active_ai_session_id TEXT, last_used_at TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX cp_chat_session_bindings_route_uq ON cp_chat_session_bindings(channel, route_scope, chat_session_id);
CREATE INDEX cp_chat_session_bindings_bridge_idx ON cp_chat_session_bindings(bridge_id);
CREATE TABLE cp_git_credentials (
  id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, scope TEXT NOT NULL, status TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision >= 0), secret_ciphertext TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE cp_git_credential_assignments (
  id TEXT PRIMARY KEY NOT NULL, instance_id TEXT NOT NULL,
  credential_id TEXT NOT NULL REFERENCES cp_git_credentials(id) ON DELETE RESTRICT,
  credential_revision INTEGER NOT NULL CHECK(credential_revision >= 0), assignment_revision INTEGER NOT NULL CHECK(assignment_revision >= 0),
  status TEXT NOT NULL, authorized_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX cp_git_credential_assignments_identity_uq ON cp_git_credential_assignments(instance_id, credential_id);
CREATE INDEX cp_git_credential_assignments_credential_idx ON cp_git_credential_assignments(credential_id, status);
CREATE TABLE cp_git_provisioning_intents (
  id TEXT PRIMARY KEY NOT NULL, instance_id TEXT NOT NULL,
  credential_id TEXT NOT NULL REFERENCES cp_git_credentials(id) ON DELETE RESTRICT,
  operation_id TEXT NOT NULL, input_digest TEXT NOT NULL, remote_url TEXT NOT NULL, ref TEXT NOT NULL, clone TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX cp_git_provisioning_intents_operation_uq ON cp_git_provisioning_intents(instance_id, operation_id);
CREATE INDEX cp_git_provisioning_intents_credential_idx ON cp_git_provisioning_intents(credential_id);
CREATE TABLE cp_git_audit (
  id TEXT PRIMARY KEY NOT NULL, action TEXT NOT NULL, credential_id TEXT NOT NULL, instance_id TEXT,
  credential_revision INTEGER, assignment_revision INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX cp_git_audit_created_idx ON cp_git_audit(created_at);
`;

const postgresqlP0Persistence = `
CREATE TABLE cp_nodes (
  id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, connection_mode TEXT NOT NULL,
  connection_path JSONB NOT NULL, connection_enabled BOOLEAN NOT NULL,
  auth_mode TEXT NOT NULL, auth_key_id TEXT, auth_secret_ciphertext TEXT, auth_paired_at TEXT, auth_pairing_status TEXT,
  endpoint TEXT, control_endpoint TEXT, container_endpoint TEXT, public_web_base TEXT, labels JSONB NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE cp_node_pairing_revocations (
  id TEXT PRIMARY KEY NOT NULL, endpoint TEXT NOT NULL, node_id TEXT NOT NULL, key_id TEXT NOT NULL,
  secret_ciphertext TEXT NOT NULL, paired_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX cp_node_pairing_revocations_node_idx ON cp_node_pairing_revocations(node_id);
CREATE TABLE cp_models (
  id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, endpoint TEXT NOT NULL, key_ciphertext TEXT NOT NULL,
  model TEXT NOT NULL, model_names JSONB NOT NULL, protocols JSONB NOT NULL, app TEXT NOT NULL,
  enabled BOOLEAN NOT NULL, display_order INTEGER NOT NULL, labels JSONB NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX cp_models_order_idx ON cp_models(display_order, name, id);
CREATE TABLE cp_chat_bridges (
  id TEXT PRIMARY KEY NOT NULL, channel TEXT NOT NULL, name TEXT NOT NULL, enabled BOOLEAN NOT NULL,
  credential_ciphertext TEXT, default_chat_id TEXT, allowed_user_ids JSONB NOT NULL, poll_interval_ms INTEGER NOT NULL,
  settings JSONB NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE cp_chat_session_bindings (
  id TEXT PRIMARY KEY NOT NULL, route_scope TEXT NOT NULL, channel TEXT NOT NULL,
  bridge_id TEXT REFERENCES cp_chat_bridges(id) ON DELETE CASCADE, chat_session_id TEXT NOT NULL,
  user_id TEXT, active_project_id TEXT, active_instance_id TEXT, active_ai_session_id TEXT, last_used_at TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX cp_chat_session_bindings_route_uq ON cp_chat_session_bindings(channel, route_scope, chat_session_id);
CREATE INDEX cp_chat_session_bindings_bridge_idx ON cp_chat_session_bindings(bridge_id);
CREATE TABLE cp_git_credentials (
  id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, scope JSONB NOT NULL, status TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision >= 0), secret_ciphertext TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE cp_git_credential_assignments (
  id TEXT PRIMARY KEY NOT NULL, instance_id TEXT NOT NULL,
  credential_id TEXT NOT NULL REFERENCES cp_git_credentials(id) ON DELETE RESTRICT,
  credential_revision INTEGER NOT NULL CHECK(credential_revision >= 0), assignment_revision INTEGER NOT NULL CHECK(assignment_revision >= 0),
  status TEXT NOT NULL, authorized_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX cp_git_credential_assignments_identity_uq ON cp_git_credential_assignments(instance_id, credential_id);
CREATE INDEX cp_git_credential_assignments_credential_idx ON cp_git_credential_assignments(credential_id, status);
CREATE TABLE cp_git_provisioning_intents (
  id TEXT PRIMARY KEY NOT NULL, instance_id TEXT NOT NULL,
  credential_id TEXT NOT NULL REFERENCES cp_git_credentials(id) ON DELETE RESTRICT,
  operation_id TEXT NOT NULL, input_digest TEXT NOT NULL, remote_url TEXT NOT NULL, ref JSONB NOT NULL, clone JSONB NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX cp_git_provisioning_intents_operation_uq ON cp_git_provisioning_intents(instance_id, operation_id);
CREATE INDEX cp_git_provisioning_intents_credential_idx ON cp_git_provisioning_intents(credential_id);
CREATE TABLE cp_git_audit (
  id TEXT PRIMARY KEY NOT NULL, action TEXT NOT NULL, credential_id TEXT NOT NULL, instance_id TEXT,
  credential_revision INTEGER, assignment_revision INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX cp_git_audit_created_idx ON cp_git_audit(created_at);
`;

const sqliteTriggerCatalog = `
CREATE TABLE cp_trigger_template_members (
  instance_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  session_trigger_id TEXT NOT NULL,
  template_id TEXT NOT NULL,
  definition_hash TEXT NOT NULL,
  state TEXT NOT NULL,
  lifecycle TEXT NOT NULL CHECK(lifecycle = 'template'),
  target TEXT NOT NULL,
  instance_revision INTEGER NOT NULL CHECK(instance_revision >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (instance_id, session_id, session_trigger_id)
);
CREATE INDEX cp_trigger_template_members_template_idx ON cp_trigger_template_members(template_id);
CREATE INDEX cp_trigger_template_members_instance_idx ON cp_trigger_template_members(instance_id);

CREATE TABLE cp_session_trigger_presence (
  instance_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  active INTEGER NOT NULL CHECK(active IN (0,1)),
  instance_revision INTEGER NOT NULL CHECK(instance_revision >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (instance_id, session_id)
);
CREATE INDEX cp_session_trigger_presence_instance_idx ON cp_session_trigger_presence(instance_id);

CREATE TABLE cp_trigger_instance_catalog_revisions (
  instance_id TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL CHECK(revision >= 0),
  updated_at TEXT NOT NULL
);

CREATE TABLE cp_trigger_catalog_revisions (
  scope TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL CHECK(revision >= 0)
);

CREATE TABLE cp_trigger_catalog_changes (
  revision INTEGER NOT NULL CHECK(revision >= 0),
  sequence INTEGER NOT NULL CHECK(sequence >= 0),
  kind TEXT NOT NULL CHECK(kind IN ('template','presence')),
  action TEXT NOT NULL CHECK(action IN ('upsert','remove')),
  template_id TEXT,
  instance_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  session_trigger_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (revision, sequence)
);
CREATE INDEX cp_trigger_catalog_changes_revision_idx ON cp_trigger_catalog_changes(revision);
`;

const sqliteTriggerTemplateSnapshots = `
CREATE TABLE cp_trigger_template_snapshots (
  template_id TEXT PRIMARY KEY NOT NULL,
  template TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

const sqliteTriggerTemplates = `
CREATE TABLE cp_trigger_templates (
  id TEXT PRIMARY KEY NOT NULL,
  config_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  source TEXT NOT NULL,
  action TEXT NOT NULL,
  policy TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX cp_trigger_templates_config_hash_idx ON cp_trigger_templates(config_hash);
`;

const postgresqlTriggerCatalog = `
CREATE TABLE cp_trigger_template_members (
  instance_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  session_trigger_id TEXT NOT NULL,
  template_id TEXT NOT NULL,
  definition_hash TEXT NOT NULL,
  state TEXT NOT NULL,
  lifecycle TEXT NOT NULL CHECK(lifecycle = 'template'),
  target JSONB NOT NULL,
  instance_revision BIGINT NOT NULL CHECK(instance_revision >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (instance_id, session_id, session_trigger_id)
);
CREATE INDEX cp_trigger_template_members_template_idx ON cp_trigger_template_members(template_id);
CREATE INDEX cp_trigger_template_members_instance_idx ON cp_trigger_template_members(instance_id);

CREATE TABLE cp_session_trigger_presence (
  instance_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  active BOOLEAN NOT NULL,
  instance_revision BIGINT NOT NULL CHECK(instance_revision >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (instance_id, session_id)
);
CREATE INDEX cp_session_trigger_presence_instance_idx ON cp_session_trigger_presence(instance_id);

CREATE TABLE cp_trigger_instance_catalog_revisions (
  instance_id TEXT PRIMARY KEY NOT NULL,
  revision BIGINT NOT NULL CHECK(revision >= 0),
  updated_at TEXT NOT NULL
);

CREATE TABLE cp_trigger_catalog_revisions (
  scope TEXT PRIMARY KEY NOT NULL,
  revision BIGINT NOT NULL CHECK(revision >= 0)
);

CREATE TABLE cp_trigger_catalog_changes (
  revision BIGINT NOT NULL CHECK(revision >= 0),
  sequence INTEGER NOT NULL CHECK(sequence >= 0),
  kind TEXT NOT NULL CHECK(kind IN ('template','presence')),
  action TEXT NOT NULL CHECK(action IN ('upsert','remove')),
  template_id TEXT,
  instance_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  session_trigger_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (revision, sequence)
);
CREATE INDEX cp_trigger_catalog_changes_revision_idx ON cp_trigger_catalog_changes(revision);
`;

const postgresqlTriggerTemplateSnapshots = `
CREATE TABLE cp_trigger_template_snapshots (
  template_id TEXT PRIMARY KEY NOT NULL,
  template JSONB NOT NULL,
  updated_at TEXT NOT NULL
);
`;

const postgresqlTriggerTemplates = `
CREATE TABLE cp_trigger_templates (
  id TEXT PRIMARY KEY NOT NULL,
  config_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  source JSONB NOT NULL,
  action JSONB NOT NULL,
  policy JSONB NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX cp_trigger_templates_config_hash_idx ON cp_trigger_templates(config_hash);
`;

const liveActivities = `
CREATE TABLE cp_activity_grants (
  installation_id TEXT PRIMARY KEY, revision BIGINT NOT NULL UNIQUE, principal TEXT NOT NULL,
  authority_id TEXT NOT NULL, origin TEXT NOT NULL, grant_json TEXT NOT NULL, target_json TEXT NOT NULL
);
`;

const notificationPush = `
CREATE TABLE IF NOT EXISTS cp_notification_grants (
  installation_id TEXT PRIMARY KEY, revision BIGINT NOT NULL UNIQUE, principal TEXT NOT NULL,
  authority_id TEXT NOT NULL, origin TEXT NOT NULL, grant_json TEXT NOT NULL, sequence BIGINT NOT NULL,
  activated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cp_notification_revisions (name TEXT PRIMARY KEY, revision BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS cp_notification_outbox (
  grant_revision BIGINT NOT NULL REFERENCES cp_notification_grants(revision) ON DELETE CASCADE,
  notification_id TEXT NOT NULL, node_id TEXT NOT NULL, instance_id TEXT NOT NULL, revision BIGINT NOT NULL,
  due_at TEXT NOT NULL, expires_at TEXT NOT NULL, attempts INTEGER NOT NULL,
  PRIMARY KEY (grant_revision, notification_id)
);
CREATE INDEX IF NOT EXISTS cp_notification_due ON cp_notification_outbox(due_at);
`;

const notificationPreferences = `
CREATE TABLE cp_notification_preferences (
  user_id TEXT NOT NULL, revision BIGINT NOT NULL, effective_at TEXT NOT NULL,
  session_completion BOOLEAN NOT NULL, agent BOOLEAN NOT NULL, through_json TEXT NOT NULL,
  PRIMARY KEY (user_id, revision)
);`;
const notificationReads = `
CREATE TABLE cp_notification_reads (
  user_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  notification_id TEXT NOT NULL,
  PRIMARY KEY(user_id, node_id, instance_id, notification_id)
);`;

const notificationCursors = `
CREATE TABLE cp_notification_read_cursors (
  user_id TEXT NOT NULL, node_id TEXT NOT NULL, instance_id TEXT NOT NULL,
  through_revision BIGINT NOT NULL CHECK(through_revision >= 0),
  PRIMARY KEY(user_id, node_id, instance_id)
);
CREATE TABLE cp_notification_sparse_reads (
  user_id TEXT NOT NULL, node_id TEXT NOT NULL, instance_id TEXT NOT NULL,
  revision BIGINT NOT NULL CHECK(revision > 0),
  PRIMARY KEY(user_id, node_id, instance_id, revision)
);
CREATE INDEX cp_notification_sparse_expiry ON cp_notification_sparse_reads(node_id, instance_id, revision);`;

const cloudUserBindings = `
-- Compatibility for v0.0.81: the previous share may have granted only a limited role.
UPDATE cp_cloud_device_pins SET status = 'revoked', revoked_at = updated_at,
  revoke_reason = 'shared-user-authorization-changed', revision = revision + 1,
  authorization_revision = authorization_revision + 1 WHERE access_mode = 'shared' AND status = 'active';
ALTER TABLE cp_cloud_device_pins DROP COLUMN role_id;
CREATE TABLE cp_thctl_approvals_next (
  instance_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES cp_users(id) ON DELETE CASCADE,
  identity_id TEXT REFERENCES cp_login_identities(id) ON DELETE CASCADE,
  device_pin_id TEXT REFERENCES cp_cloud_device_pins(id) ON DELETE CASCADE,
  device_session_id TEXT,
  approved_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK ((identity_id IS NULL) <> (device_pin_id IS NULL)),
  CHECK ((device_pin_id IS NULL) = (device_session_id IS NULL))
);
INSERT INTO cp_thctl_approvals_next (instance_id, user_id, identity_id, approved_at, updated_at)
  SELECT instance_id, user_id, identity_id, approved_at, updated_at FROM cp_thctl_instance_approvals;
DROP TABLE cp_thctl_instance_approvals;
ALTER TABLE cp_thctl_approvals_next RENAME TO cp_thctl_instance_approvals;
CREATE INDEX cp_thctl_instance_approvals_user_idx ON cp_thctl_instance_approvals(user_id);
`;

const sqliteThMiniAppCatalog = `
CREATE TABLE cp_th_mini_app_catalog_sources (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('official','third-party')),
  url TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
  status TEXT NOT NULL CHECK(status IN ('ready','stale','error','pending')),
  last_attempt_at TEXT,
  last_success_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX cp_th_mini_app_catalog_sources_url_uq ON cp_th_mini_app_catalog_sources(url);
CREATE TABLE cp_th_mini_app_catalog_snapshots (
  source_id TEXT PRIMARY KEY NOT NULL REFERENCES cp_th_mini_app_catalog_sources(id) ON DELETE CASCADE,
  document_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);
CREATE TABLE cp_th_mini_app_catalog_revisions (
  scope TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL CHECK(revision >= 0)
);
`;

const postgresqlThMiniAppCatalog = `
CREATE TABLE cp_th_mini_app_catalog_sources (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('official','third-party')),
  url TEXT NOT NULL,
  enabled BOOLEAN NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('ready','stale','error','pending')),
  last_attempt_at TEXT,
  last_success_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX cp_th_mini_app_catalog_sources_url_uq ON cp_th_mini_app_catalog_sources(url);
CREATE TABLE cp_th_mini_app_catalog_snapshots (
  source_id TEXT PRIMARY KEY NOT NULL REFERENCES cp_th_mini_app_catalog_sources(id) ON DELETE CASCADE,
  document_json JSONB NOT NULL,
  fetched_at TEXT NOT NULL
);
CREATE TABLE cp_th_mini_app_catalog_revisions (
  scope TEXT PRIMARY KEY NOT NULL,
  revision BIGINT NOT NULL CHECK(revision >= 0)
);
`;

function consolidateThMiniAppCatalog(documentType: "TEXT" | "JSONB") {
  return `
ALTER TABLE cp_th_mini_app_catalog_sources ADD COLUMN document_json ${documentType}
  CHECK(document_json IS NULL OR last_success_at IS NOT NULL);
UPDATE cp_th_mini_app_catalog_sources AS source
  SET document_json = snapshot.document_json, last_success_at = snapshot.fetched_at
  FROM cp_th_mini_app_catalog_snapshots AS snapshot WHERE snapshot.source_id = source.id;
DROP TABLE cp_th_mini_app_catalog_snapshots;
`;
}

export const sqliteMigrations = [
  migration("0001_user_access", sqliteInitial),
  migration("0002_p0_persistence", sqliteP0Persistence),
  migration("0003_p0_pairing_revoke_phase", "ALTER TABLE cp_node_pairing_revocations ADD COLUMN phase TEXT NOT NULL DEFAULT 'pending-compensation';"),
  migration("0004_p0_chat_credential_metadata", `ALTER TABLE cp_chat_bridges ADD COLUMN credential_metadata TEXT NOT NULL DEFAULT '{"tokenSet":false,"clientSecretSet":false,"appSecretSet":false}';`),
  migration("0005_model_legacy_projections", `
CREATE TABLE cp_model_legacy_projections (
  id TEXT PRIMARY KEY NOT NULL, model_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX cp_model_legacy_projections_model_idx ON cp_model_legacy_projections(model_id);
`),
  migration("0006_cli_sessions", `
ALTER TABLE cp_user_sessions RENAME TO cp_user_sessions_pre_cli;
CREATE TABLE cp_user_sessions (
  id TEXT PRIMARY KEY NOT NULL, identity_id TEXT NOT NULL REFERENCES cp_login_identities(id) ON DELETE CASCADE,
  authorization_revision INTEGER NOT NULL,
  token_hash TEXT NOT NULL, expires_at TEXT NOT NULL, last_seen_at TEXT,
  client_type TEXT NOT NULL CHECK(client_type IN ('web','mobile','cli')),
  device TEXT, client_info TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
INSERT INTO cp_user_sessions (id, identity_id, authorization_revision, token_hash, expires_at, last_seen_at, client_type, device, client_info, created_at, updated_at)
  SELECT id, identity_id, authorization_revision, token_hash, expires_at, last_seen_at, client_type, device, NULL, created_at, updated_at
  FROM cp_user_sessions_pre_cli;
DROP TABLE cp_user_sessions_pre_cli;
CREATE UNIQUE INDEX cp_user_sessions_token_hash_uq ON cp_user_sessions(token_hash);
CREATE INDEX cp_user_sessions_identity_idx ON cp_user_sessions(identity_id);
CREATE INDEX cp_user_sessions_expiry_idx ON cp_user_sessions(expires_at);
`),
  // Compatibility for the local-session release: rebuild both tables so the identities CHECK
  // constraint also accepts the built-in local-trust operator. SQLite rewrites foreign key
  // references when a table is renamed, so the referencing sessions table is rebuilt as well.
  migration("0007_local_trust_identities", `
ALTER TABLE cp_user_sessions RENAME TO cp_user_sessions_pre_local_trust;
ALTER TABLE cp_login_identities RENAME TO cp_login_identities_pre_local_trust;
CREATE TABLE cp_login_identities (
  id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL REFERENCES cp_users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('local-password','oidc','oauth','local-trust')), normalized_login_name TEXT, password_hash TEXT,
  requires_password_change INTEGER, provider_id TEXT, subject TEXT, verified_email TEXT, last_used_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
INSERT INTO cp_login_identities (id, user_id, kind, normalized_login_name, password_hash, requires_password_change, provider_id, subject, verified_email, last_used_at, created_at, updated_at)
  SELECT id, user_id, kind, normalized_login_name, password_hash, requires_password_change, provider_id, subject, verified_email, last_used_at, created_at, updated_at
  FROM cp_login_identities_pre_local_trust;
CREATE TABLE cp_user_sessions (
  id TEXT PRIMARY KEY NOT NULL, identity_id TEXT NOT NULL REFERENCES cp_login_identities(id) ON DELETE CASCADE,
  authorization_revision INTEGER NOT NULL,
  token_hash TEXT NOT NULL, expires_at TEXT NOT NULL, last_seen_at TEXT,
  client_type TEXT NOT NULL CHECK(client_type IN ('web','mobile','cli')),
  device TEXT, client_info TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
INSERT INTO cp_user_sessions (id, identity_id, authorization_revision, token_hash, expires_at, last_seen_at, client_type, device, client_info, created_at, updated_at)
  SELECT id, identity_id, authorization_revision, token_hash, expires_at, last_seen_at, client_type, device, client_info, created_at, updated_at
  FROM cp_user_sessions_pre_local_trust;
DROP TABLE cp_user_sessions_pre_local_trust;
DROP TABLE cp_login_identities_pre_local_trust;
CREATE UNIQUE INDEX cp_login_identities_login_name_uq ON cp_login_identities(normalized_login_name);
CREATE UNIQUE INDEX cp_login_identities_provider_subject_uq ON cp_login_identities(provider_id, subject);
CREATE INDEX cp_login_identities_user_idx ON cp_login_identities(user_id);
CREATE UNIQUE INDEX cp_user_sessions_token_hash_uq ON cp_user_sessions(token_hash);
CREATE INDEX cp_user_sessions_identity_idx ON cp_user_sessions(identity_id);
CREATE INDEX cp_user_sessions_expiry_idx ON cp_user_sessions(expires_at);
`),
  migration("0008_model_request_mappings", "ALTER TABLE cp_models ADD COLUMN mappings TEXT NOT NULL DEFAULT '[]';"),
  migration("0009_drop_model_legacy_projections", "DROP TABLE IF EXISTS cp_model_legacy_projections;"),
  migration("0010_cloud_device_trust", `
CREATE TABLE cp_cloud_device_pins (
  id TEXT PRIMARY KEY NOT NULL,
  binding_id TEXT NOT NULL, account_id TEXT NOT NULL, owner_account_id TEXT NOT NULL,
  access_mode TEXT NOT NULL CHECK(access_mode IN ('owner','shared')),
  share_grant_id TEXT, share_revision INTEGER CHECK(share_revision IS NULL OR share_revision > 0),
  cloud_access_role_id TEXT NOT NULL, device_public_key TEXT NOT NULL,
  reported_name TEXT NOT NULL, client_kind TEXT NOT NULL, client_platform TEXT NOT NULL, client_version TEXT,
  role_id TEXT NOT NULL REFERENCES cp_roles(id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK(status IN ('active','revoked')), label TEXT,
  approved_by_actor_type TEXT NOT NULL CHECK(approved_by_actor_type IN ('user','cloud-account','system')),
  approved_by_actor_id TEXT NOT NULL, approved_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
  revoked_at TEXT, revoke_reason TEXT,
  authorization_revision INTEGER NOT NULL CHECK(authorization_revision > 0),
  revision INTEGER NOT NULL CHECK(revision > 0),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK ((access_mode = 'owner' AND owner_account_id = account_id AND share_grant_id IS NULL AND share_revision IS NULL)
    OR (access_mode = 'shared' AND owner_account_id <> account_id AND share_grant_id IS NOT NULL))
);
CREATE UNIQUE INDEX cp_cloud_device_pins_active_context_uq ON cp_cloud_device_pins(
  binding_id, account_id, owner_account_id, access_mode, coalesce(share_grant_id, ''), cloud_access_role_id, device_public_key
) WHERE status = 'active';
CREATE INDEX cp_cloud_device_pins_binding_idx ON cp_cloud_device_pins(binding_id, status);
CREATE INDEX cp_cloud_device_pins_device_idx ON cp_cloud_device_pins(device_public_key);

CREATE TABLE cp_cloud_device_trust_requests (
  id TEXT PRIMARY KEY NOT NULL,
  binding_id TEXT NOT NULL, account_id TEXT NOT NULL, owner_account_id TEXT NOT NULL,
  access_mode TEXT NOT NULL CHECK(access_mode IN ('owner','shared')),
  share_grant_id TEXT, share_revision INTEGER CHECK(share_revision IS NULL OR share_revision > 0),
  cloud_access_role_id TEXT NOT NULL, device_public_key TEXT NOT NULL,
  reported_name TEXT NOT NULL, client_kind TEXT NOT NULL, client_platform TEXT NOT NULL, client_version TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','expired')),
  reason TEXT NOT NULL CHECK(reason IN ('first-seen','role-changed','share-role-changed')),
  requested_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, expires_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by_actor_type TEXT CHECK(decided_by_actor_type IS NULL OR decided_by_actor_type IN ('user','cloud-account','system')),
  decided_by_actor_id TEXT, decided_role_id TEXT REFERENCES cp_roles(id) ON DELETE RESTRICT,
  decision_reason TEXT, approved_pin_id TEXT REFERENCES cp_cloud_device_pins(id) ON DELETE SET NULL,
  revision INTEGER NOT NULL CHECK(revision > 0),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK ((access_mode = 'owner' AND owner_account_id = account_id AND share_grant_id IS NULL AND share_revision IS NULL)
    OR (access_mode = 'shared' AND owner_account_id <> account_id AND share_grant_id IS NOT NULL))
);
CREATE UNIQUE INDEX cp_cloud_device_trust_requests_pending_context_uq ON cp_cloud_device_trust_requests(
  binding_id, account_id, owner_account_id, access_mode, coalesce(share_grant_id, ''), cloud_access_role_id, device_public_key
) WHERE status = 'pending';
CREATE INDEX cp_cloud_device_trust_requests_pending_idx ON cp_cloud_device_trust_requests(binding_id, status, expires_at);
CREATE INDEX cp_cloud_device_trust_requests_device_idx ON cp_cloud_device_trust_requests(device_public_key);

CREATE TABLE cp_cloud_device_trust_audit (
  id TEXT PRIMARY KEY NOT NULL, action TEXT NOT NULL, binding_id TEXT NOT NULL,
  request_id TEXT, pin_id TEXT, account_id TEXT NOT NULL, device_public_key TEXT NOT NULL, device_fingerprint TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK(actor_type IN ('user','cloud-account','system')), actor_id TEXT NOT NULL, actor_role_id TEXT,
  reason TEXT, details TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX cp_cloud_device_trust_audit_created_idx ON cp_cloud_device_trust_audit(created_at);
CREATE INDEX cp_cloud_device_trust_audit_binding_idx ON cp_cloud_device_trust_audit(binding_id, created_at);

CREATE TABLE cp_cloud_device_trust_revisions (
  binding_id TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL CHECK(revision > 0)
);
`),
  migration("0011_cloud_device_trust_revision_bigint", "SELECT 1;"),
  migration("0012_cloud_device_trust_authorization_revision_bigint", "SELECT 1;"),
  migration("0013_model_pending_node_edits", `
CREATE TABLE cp_model_pending_node_edits (
  id TEXT PRIMARY KEY NOT NULL, model_id TEXT NOT NULL, node_id TEXT NOT NULL,
  patch_ciphertext TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX cp_model_pending_node_edits_identity_uq ON cp_model_pending_node_edits(model_id, node_id);
CREATE INDEX cp_model_pending_node_edits_node_idx ON cp_model_pending_node_edits(node_id);
`),
  migration("0014_model_provider_capabilities", `ALTER TABLE cp_models ADD COLUMN capabilities TEXT NOT NULL DEFAULT '{"image":false}';`),
  migration("0015_thctl_instance_approvals", `
CREATE TABLE cp_thctl_instance_approvals (
  instance_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES cp_users(id) ON DELETE CASCADE,
  identity_id TEXT NOT NULL REFERENCES cp_login_identities(id) ON DELETE CASCADE,
  approved_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX cp_thctl_instance_approvals_user_idx ON cp_thctl_instance_approvals(user_id);
`),
  migration("0016_trigger_catalog", sqliteTriggerCatalog),
  migration("0017_trigger_template_snapshots", sqliteTriggerTemplateSnapshots),
  migration("0018_trigger_templates", sqliteTriggerTemplates),
  migration("0019_notification_reads", notificationReads),
  migration("0020_notification_push", notificationPush),
  migration("0021_live_activities", liveActivities),
  migration("0022_notification_cursors", notificationCursors),
  migration("0023_cloud_user_bindings", cloudUserBindings),
  migration("0024_notification_preferences", notificationPreferences),
  migration("0024_th_mini_app_catalog", sqliteThMiniAppCatalog),
  migration("0025_th_mini_app_catalog_consolidation", consolidateThMiniAppCatalog("TEXT")),
];
export const postgresqlMigrations = [
  migration("0001_user_access", postgresqlInitial),
  migration("0002_p0_persistence", postgresqlP0Persistence),
  migration("0003_p0_pairing_revoke_phase", "ALTER TABLE cp_node_pairing_revocations ADD COLUMN phase TEXT NOT NULL DEFAULT 'pending-compensation';"),
  migration("0004_p0_chat_credential_metadata", `ALTER TABLE cp_chat_bridges ADD COLUMN credential_metadata JSONB NOT NULL DEFAULT '{"tokenSet":false,"clientSecretSet":false,"appSecretSet":false}'::jsonb;`),
  migration("0005_model_legacy_projections", `
CREATE TABLE cp_model_legacy_projections (
  id TEXT PRIMARY KEY NOT NULL, model_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX cp_model_legacy_projections_model_idx ON cp_model_legacy_projections(model_id);
`),
  migration("0006_cli_sessions", `
ALTER TABLE cp_user_sessions DROP CONSTRAINT IF EXISTS cp_user_sessions_client_type_check;
ALTER TABLE cp_user_sessions ADD CONSTRAINT cp_user_sessions_client_type_check CHECK (client_type IN ('web','mobile','cli'));
ALTER TABLE cp_user_sessions ADD COLUMN IF NOT EXISTS client_info JSONB;
`),
  migration("0007_local_trust_identities", `
ALTER TABLE cp_login_identities DROP CONSTRAINT IF EXISTS cp_login_identities_kind_check;
ALTER TABLE cp_login_identities ADD CONSTRAINT cp_login_identities_kind_check CHECK (kind IN ('local-password','oidc','oauth','local-trust'));
`),
  migration("0008_model_request_mappings", "ALTER TABLE cp_models ADD COLUMN mappings JSONB NOT NULL DEFAULT '[]'::jsonb;"),
  migration("0009_drop_model_legacy_projections", "DROP TABLE IF EXISTS cp_model_legacy_projections;"),
  migration("0010_cloud_device_trust", `
CREATE TABLE cp_cloud_device_pins (
  id TEXT PRIMARY KEY NOT NULL,
  binding_id TEXT NOT NULL, account_id TEXT NOT NULL, owner_account_id TEXT NOT NULL,
  access_mode TEXT NOT NULL CHECK(access_mode IN ('owner','shared')),
  share_grant_id TEXT, share_revision INTEGER CHECK(share_revision IS NULL OR share_revision > 0),
  cloud_access_role_id TEXT NOT NULL, device_public_key TEXT NOT NULL,
  reported_name TEXT NOT NULL, client_kind TEXT NOT NULL, client_platform TEXT NOT NULL, client_version TEXT,
  role_id TEXT NOT NULL REFERENCES cp_roles(id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK(status IN ('active','revoked')), label TEXT,
  approved_by_actor_type TEXT NOT NULL CHECK(approved_by_actor_type IN ('user','cloud-account','system')),
  approved_by_actor_id TEXT NOT NULL, approved_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
  revoked_at TEXT, revoke_reason TEXT,
  authorization_revision INTEGER NOT NULL CHECK(authorization_revision > 0),
  revision INTEGER NOT NULL CHECK(revision > 0),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK ((access_mode = 'owner' AND owner_account_id = account_id AND share_grant_id IS NULL AND share_revision IS NULL)
    OR (access_mode = 'shared' AND owner_account_id <> account_id AND share_grant_id IS NOT NULL))
);
CREATE UNIQUE INDEX cp_cloud_device_pins_active_context_uq ON cp_cloud_device_pins(
  binding_id, account_id, owner_account_id, access_mode, coalesce(share_grant_id, ''), cloud_access_role_id, device_public_key
) WHERE status = 'active';
CREATE INDEX cp_cloud_device_pins_binding_idx ON cp_cloud_device_pins(binding_id, status);
CREATE INDEX cp_cloud_device_pins_device_idx ON cp_cloud_device_pins(device_public_key);

CREATE TABLE cp_cloud_device_trust_requests (
  id TEXT PRIMARY KEY NOT NULL,
  binding_id TEXT NOT NULL, account_id TEXT NOT NULL, owner_account_id TEXT NOT NULL,
  access_mode TEXT NOT NULL CHECK(access_mode IN ('owner','shared')),
  share_grant_id TEXT, share_revision INTEGER CHECK(share_revision IS NULL OR share_revision > 0),
  cloud_access_role_id TEXT NOT NULL, device_public_key TEXT NOT NULL,
  reported_name TEXT NOT NULL, client_kind TEXT NOT NULL, client_platform TEXT NOT NULL, client_version TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','expired')),
  reason TEXT NOT NULL CHECK(reason IN ('first-seen','role-changed','share-role-changed')),
  requested_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, expires_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by_actor_type TEXT CHECK(decided_by_actor_type IS NULL OR decided_by_actor_type IN ('user','cloud-account','system')),
  decided_by_actor_id TEXT, decided_role_id TEXT REFERENCES cp_roles(id) ON DELETE RESTRICT,
  decision_reason TEXT, approved_pin_id TEXT REFERENCES cp_cloud_device_pins(id) ON DELETE SET NULL,
  revision INTEGER NOT NULL CHECK(revision > 0),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK ((access_mode = 'owner' AND owner_account_id = account_id AND share_grant_id IS NULL AND share_revision IS NULL)
    OR (access_mode = 'shared' AND owner_account_id <> account_id AND share_grant_id IS NOT NULL))
);
CREATE UNIQUE INDEX cp_cloud_device_trust_requests_pending_context_uq ON cp_cloud_device_trust_requests(
  binding_id, account_id, owner_account_id, access_mode, coalesce(share_grant_id, ''), cloud_access_role_id, device_public_key
) WHERE status = 'pending';
CREATE INDEX cp_cloud_device_trust_requests_pending_idx ON cp_cloud_device_trust_requests(binding_id, status, expires_at);
CREATE INDEX cp_cloud_device_trust_requests_device_idx ON cp_cloud_device_trust_requests(device_public_key);

CREATE TABLE cp_cloud_device_trust_audit (
  id TEXT PRIMARY KEY NOT NULL, action TEXT NOT NULL, binding_id TEXT NOT NULL,
  request_id TEXT, pin_id TEXT, account_id TEXT NOT NULL, device_public_key TEXT NOT NULL, device_fingerprint TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK(actor_type IN ('user','cloud-account','system')), actor_id TEXT NOT NULL, actor_role_id TEXT,
  reason TEXT, details JSONB NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX cp_cloud_device_trust_audit_created_idx ON cp_cloud_device_trust_audit(created_at);
CREATE INDEX cp_cloud_device_trust_audit_binding_idx ON cp_cloud_device_trust_audit(binding_id, created_at);

CREATE TABLE cp_cloud_device_trust_revisions (
  binding_id TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL CHECK(revision > 0)
);
`),
  migration("0011_cloud_device_trust_revision_bigint", "ALTER TABLE cp_cloud_device_trust_revisions ALTER COLUMN revision TYPE BIGINT;"),
  migration("0012_cloud_device_trust_authorization_revision_bigint", "ALTER TABLE cp_cloud_device_pins ALTER COLUMN authorization_revision TYPE BIGINT;"),
  migration("0013_model_pending_node_edits", `
CREATE TABLE cp_model_pending_node_edits (
  id TEXT PRIMARY KEY NOT NULL, model_id TEXT NOT NULL, node_id TEXT NOT NULL,
  patch_ciphertext TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX cp_model_pending_node_edits_identity_uq ON cp_model_pending_node_edits(model_id, node_id);
CREATE INDEX cp_model_pending_node_edits_node_idx ON cp_model_pending_node_edits(node_id);
`),
  migration("0014_model_provider_capabilities", `ALTER TABLE cp_models ADD COLUMN capabilities JSONB NOT NULL DEFAULT '{"image":false}'::jsonb;`),
  migration("0015_thctl_instance_approvals", `
CREATE TABLE cp_thctl_instance_approvals (
  instance_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES cp_users(id) ON DELETE CASCADE,
  identity_id TEXT NOT NULL REFERENCES cp_login_identities(id) ON DELETE CASCADE,
  approved_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX cp_thctl_instance_approvals_user_idx ON cp_thctl_instance_approvals(user_id);
`),
  migration("0016_trigger_catalog", postgresqlTriggerCatalog),
  migration("0017_trigger_template_snapshots", postgresqlTriggerTemplateSnapshots),
  migration("0018_trigger_templates", postgresqlTriggerTemplates),
  migration("0019_notification_reads", notificationReads),
  migration("0020_notification_push", notificationPush),
  migration("0021_live_activities", liveActivities),
  migration("0022_notification_cursors", notificationCursors),
  migration("0023_cloud_user_bindings", cloudUserBindings),
  migration("0024_notification_preferences", notificationPreferences),
  migration("0024_th_mini_app_catalog", postgresqlThMiniAppCatalog),
  migration("0025_th_mini_app_catalog_consolidation", consolidateThMiniAppCatalog("JSONB")),
];

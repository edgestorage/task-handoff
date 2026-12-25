use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    normalize_ai_session_builtin_providers, AiSessionBuiltinProvider,
    AiSessionSideChatCapabilities, AiSessionsSnapshot,
    ControlledInstanceAppInstallEnvironmentCapabilities, EmbeddedBrowserChannelCapabilities,
    InstanceShellCapabilities, ThMiniAppCapabilities, ThMiniAppDebugCapabilities,
    ThctlInstanceConnectionsCapabilities, CONTROL_PLANE_PROTOCOL_VERSION,
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoragePaths {
    pub config_path: String,
    pub data_dir: String,
    pub app_catalog_dir: String,
    pub app_sessions_dir: String,
    pub triggers_dir: String,
    pub runtime_dir: String,
    pub events_dir: String,
    pub artifact_dir: String,
    pub log_dir: String,
    pub web_token_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BuildInfo {
    pub component: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub package_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub package_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub protocol_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub build_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub built_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub git_commit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_digest: Option<String>,
}

impl BuildInfo {
    pub fn for_controlled_instance(package_version: impl Into<String>) -> Self {
        Self {
            component: "controlled-instance".to_string(),
            package_name: Some("@task-handoff/controlled-instance".to_string()),
            package_version: Some(package_version.into()),
            protocol_version: Some(CONTROL_PLANE_PROTOCOL_VERSION.to_string()),
            build_id: env_optional("TASK_HANDOFF_BUILD_ID"),
            built_at: env_optional("TASK_HANDOFF_BUILT_AT"),
            git_commit: env_optional("TASK_HANDOFF_GIT_COMMIT"),
            image_ref: env_optional("TASK_HANDOFF_IMAGE_REF"),
            image_digest: env_optional("TASK_HANDOFF_IMAGE_DIGEST"),
        }
    }
}

fn env_optional(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceGitStatus {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(rename = "ref", skip_serializing_if = "Option::is_none")]
    pub git_ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_commit: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceStorageStatus {
    pub data_dir: String,
    pub log_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceStatus {
    pub mode: String,
    pub status: String,
    pub path: String,
    pub exists: bool,
    pub git: WorkspaceGitStatus,
    pub storage: WorkspaceStorageStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppInventorySnapshot {
    pub items: Vec<Value>,
    pub observed_at: String,
    pub issues: Vec<Value>,
}

impl Default for AppInventorySnapshot {
    fn default() -> Self {
        Self {
            items: Vec::new(),
            observed_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            issues: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppCounts {
    pub running_count: u64,
    pub problem_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InstanceStatusSnapshot {
    pub status: String,
    pub health: String,
    pub instance_version: String,
    pub protocol_version: String,
    pub build: BuildInfo,
    pub control_mode: String,
    pub capabilities: ControlledInstanceCapabilities,
    pub app_inventory: AppInventorySnapshot,
    pub apps: AppCounts,
    pub ai_sessions: AiSessionsSnapshot,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub triggers: Option<Value>,
    pub workspace: WorkspaceStatus,
    pub target: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ControlledInstanceCapabilities {
    pub features: FeatureCapabilities,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FeatureCapabilities {
    pub app_runtime: bool,
    pub tty: bool,
    pub gui: bool,
    pub browser: bool,
    pub browser_tunnel: bool,
    pub screenshots: bool,
    pub logs: bool,
    pub ai_session_workspace_selection: bool,
    pub ai_session_workspace_checkout: bool,
    #[serde(default)]
    pub ai_session_history_search: bool,
    #[serde(default)]
    pub ai_session_creation_mentions: bool,
    pub ai_session_persistence_settings: bool,
    #[serde(default)]
    pub ai_session_next_input_suggestion: bool,
    #[serde(default)]
    pub ai_session_next_input_suggestion_reasoning_effort: bool,
    #[serde(default)]
    pub ai_session_next_input_suggestion_model_selection: bool,
    pub private_model_catalog: bool,
    pub codex_managed_settings: bool,
    pub node_agent_connection_update: bool,
    pub git_cli_credential_broker: bool,
    pub git_credential_proxy: bool,
    pub repository_path_search: bool,
    #[serde(default)]
    pub repository_file_content: bool,
    #[serde(default)]
    pub runtime_files: bool,
    #[serde(default)]
    pub runtime_file_drives: bool,
    pub repository_worktree_move_to_main: bool,
    #[serde(default)]
    pub repository_stage_hunk: bool,
    pub ai_session_send_idempotency: bool,
    #[serde(default)]
    pub ai_session_message_mentions: bool,
    #[serde(default)]
    pub ai_session_resource_mentions: bool,
    #[serde(default, deserialize_with = "deserialize_true_only_capability")]
    pub app_session_terminal_input: bool,
    #[serde(default)]
    pub ai_session_browser_target_mentions: bool,
    pub ai_session_queue_pause: bool,
    #[serde(default)]
    pub ai_session_attachment_only_messages: bool,
    pub model_relay: ModelRelayCapabilities,
    pub managed_model_environment: ManagedModelEnvironmentCapabilities,
    pub app_install_environment: ControlledInstanceAppInstallEnvironmentCapabilities,
    #[serde(default, deserialize_with = "deserialize_true_only_capability")]
    pub app_version_selection: bool,
    pub ai_session_timeline: AiSessionTimelineCapabilities,
    pub ai_session_conversation_attachments: AiSessionConversationAttachmentCapabilities,
    pub ai_session_providers: Vec<AiSessionProviderCapability>,
    pub instance_shell: InstanceShellCapabilities,
    #[serde(default)]
    pub triggers: TriggerCapabilities,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_th_mini_app_capabilities"
    )]
    pub th_mini_apps: ThMiniAppCapabilities,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::deserialize_th_mini_app_debug_capabilities"
    )]
    pub th_mini_app_debug: Option<ThMiniAppDebugCapabilities>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::deserialize_remote_desktop"
    )]
    pub remote_desktop: Option<crate::RemoteDesktopCapabilities>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::deserialize_embedded_browser_channel"
    )]
    pub embedded_browser_channel: Option<EmbeddedBrowserChannelCapabilities>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_thctl_instance_connections"
    )]
    pub thctl_instance_connections: ThctlInstanceConnectionsCapabilities,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModelRelayCapabilities {
    pub protocols: Vec<String>,
    pub streaming: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct TriggerCapabilities {
    pub templates: bool,
    pub session_triggers: bool,
    // Additive capability for target-session busy semantics, private pending
    // merging, atomic dispatch, and deferWhileBusy manual acknowledgements.
    // Missing fields deserialize as false so legacy instances stay explicit.
    pub session_busy_policy: bool,
    pub max_runs: bool,
    pub expiry: bool,
    pub source_session: bool,
    pub message_events: bool,
    pub script: bool,
    pub script_run_with_instance: bool,
    pub script_runtime: bool,
    pub template_propagation: bool,
    pub cross_instance: bool,
    pub revisioned_events: bool,
    pub member_catalog: bool,
    pub session_presence: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ManagedModelEnvironmentCapabilities {
    pub open_code_config: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionTimelineCapabilities {
    pub session_read_agents: Vec<String>,
    pub turn_read_agents: Vec<String>,
    pub live_item_agents: Vec<String>,
    #[serde(default)]
    pub tool_activity_agents: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionConversationAttachmentCapabilities {
    pub metadata_agents: Vec<String>,
    pub content_agents: Vec<String>,
    pub upload_agents: Vec<String>,
    pub retention_settings: bool,
    pub file_size_limit_settings: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionProviderCapability {
    pub agent: String,
    pub actions: AiSessionProviderActions,
    pub permission_modes: Vec<String>,
    pub timeline: AiSessionProviderTimelineCapabilities,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_selection: Option<AiSessionModelSelectionCapabilities>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<AiSessionReasoningEffortCapabilities>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hierarchy: Option<AiSessionHierarchyCapabilities>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_ai_session_mentions"
    )]
    pub mentions: Option<AiSessionMentionCapabilities>,
    /// Compatibility for the subscription rollout: absence or a malformed
    /// document disables only account/subscription operations for this Agent.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_ai_session_subscription"
    )]
    pub subscription: Option<AiSessionSubscriptionCapabilities>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum AiSessionSubscriptionLoginInteraction {
    DeviceCode,
    Browser,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct AiSessionSubscriptionCapabilities {
    #[serde(deserialize_with = "deserialize_true_only_capability")]
    pub status: bool,
    #[serde(deserialize_with = "deserialize_ai_session_subscription_login_interactions")]
    pub login_interactions: Vec<AiSessionSubscriptionLoginInteraction>,
    #[serde(deserialize_with = "deserialize_true_only_capability")]
    pub cancel_login: bool,
    #[serde(deserialize_with = "deserialize_true_only_capability")]
    pub logout: bool,
    #[serde(deserialize_with = "deserialize_true_only_capability")]
    pub models: bool,
    #[serde(deserialize_with = "deserialize_true_only_capability")]
    pub usage: bool,
    #[serde(deserialize_with = "deserialize_true_only_capability")]
    pub notifications: bool,
}

fn deserialize_ai_session_subscription<'de, D>(
    deserializer: D,
) -> Result<Option<AiSessionSubscriptionCapabilities>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    let Some(value @ Value::Object(_)) = value else {
        return Ok(None);
    };
    Ok(serde_json::from_value(value).ok())
}

fn deserialize_ai_session_subscription_login_interactions<'de, D>(
    deserializer: D,
) -> Result<Vec<AiSessionSubscriptionLoginInteraction>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    let Some(Value::Array(entries)) = value else {
        return Ok(Vec::new());
    };
    let mut interactions = Vec::new();
    for entry in entries {
        let Some(entry) = entry.as_str() else {
            continue;
        };
        let interaction = match entry.trim() {
            "device-code" => AiSessionSubscriptionLoginInteraction::DeviceCode,
            "browser" => AiSessionSubscriptionLoginInteraction::Browser,
            _ => continue,
        };
        if !interactions.contains(&interaction) && interactions.len() < 4 {
            interactions.push(interaction);
        }
    }
    Ok(interactions)
}

fn deserialize_ai_session_mentions<'de, D>(
    deserializer: D,
) -> Result<Option<AiSessionMentionCapabilities>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(value.and_then(|value| serde_json::from_value(value).ok()))
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionProviderActions {
    pub create: bool,
    pub send: bool,
    pub queue: bool,
    pub steer: bool,
    pub interrupt: bool,
    pub archive: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub history_resume: Option<bool>,
    pub delete: bool,
    pub fork: bool,
    pub rename: bool,
    pub approval_decisions: Vec<String>,
    /// Compatibility for v0.0.67: missing or malformed values disable only the
    /// ephemeral Story side-chat entry and never the rest of the provider.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_ai_session_side_chat"
    )]
    pub side_chat: Option<AiSessionSideChatCapabilities>,
}

fn deserialize_ai_session_side_chat<'de, D>(
    deserializer: D,
) -> Result<Option<AiSessionSideChatCapabilities>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(value.and_then(|value| serde_json::from_value(value).ok()))
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionProviderTimelineCapabilities {
    pub session_read: bool,
    pub turn_read: bool,
    pub live_items: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct AiSessionMentionCapabilities {
    pub files: bool,
    pub directories: bool,
    pub skills: bool,
    pub plugins: bool,
    pub apps: bool,
    #[serde(default, deserialize_with = "deserialize_true_only_capability")]
    pub terminal: bool,
    #[serde(default, deserialize_with = "deserialize_true_only_capability")]
    pub ai_sessions: bool,
    #[serde(default, deserialize_with = "deserialize_true_only_capability")]
    pub browser_tabs: bool,
    #[serde(deserialize_with = "deserialize_mention_references")]
    pub references: AiSessionMentionReferenceCapabilities,
}

impl AiSessionMentionCapabilities {
    pub const fn files_and_directories() -> Self {
        Self {
            files: true,
            directories: true,
            skills: false,
            plugins: false,
            apps: false,
            terminal: false,
            ai_sessions: false,
            browser_tabs: false,
            references: AiSessionMentionReferenceCapabilities {
                files: true,
                directories: true,
                terminal: false,
                ai_sessions: false,
                browser_tabs: false,
                instances: false,
            },
        }
    }

    pub const fn workspace_and_skills() -> Self {
        Self {
            files: true,
            directories: true,
            skills: true,
            plugins: false,
            apps: false,
            terminal: true,
            ai_sessions: true,
            browser_tabs: true,
            references: AiSessionMentionReferenceCapabilities {
                files: true,
                directories: true,
                terminal: true,
                ai_sessions: true,
                browser_tabs: true,
                instances: true,
            },
        }
    }

    pub const fn all() -> Self {
        Self {
            files: true,
            directories: true,
            skills: true,
            plugins: true,
            apps: true,
            terminal: true,
            ai_sessions: true,
            browser_tabs: true,
            references: AiSessionMentionReferenceCapabilities {
                files: true,
                directories: true,
                terminal: true,
                ai_sessions: true,
                browser_tabs: true,
                instances: true,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct AiSessionMentionReferenceCapabilities {
    #[serde(default, deserialize_with = "deserialize_true_only_capability")]
    pub instances: bool,
    pub files: bool,
    pub directories: bool,
    #[serde(default, deserialize_with = "deserialize_true_only_capability")]
    pub terminal: bool,
    #[serde(default, deserialize_with = "deserialize_true_only_capability")]
    pub ai_sessions: bool,
    #[serde(default, deserialize_with = "deserialize_true_only_capability")]
    pub browser_tabs: bool,
}

fn deserialize_true_only_capability<'de, D>(deserializer: D) -> Result<bool, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(matches!(value, Some(Value::Bool(true))))
}

fn deserialize_mention_references<'de, D>(
    deserializer: D,
) -> Result<AiSessionMentionReferenceCapabilities, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    let resource_flags = value.as_ref().and_then(Value::as_object).map(|object| {
        (
            matches!(object.get("terminal"), Some(Value::Bool(true))),
            matches!(object.get("aiSessions"), Some(Value::Bool(true))),
            matches!(object.get("browserTabs"), Some(Value::Bool(true))),
            matches!(object.get("instances"), Some(Value::Bool(true))),
        )
    });
    let mut references: AiSessionMentionReferenceCapabilities = value
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default();
    if let Some((terminal, ai_sessions, browser_tabs, instances)) = resource_flags {
        references.terminal = terminal;
        references.ai_sessions = ai_sessions;
        references.browser_tabs = browser_tabs;
        references.instances = instances;
    }
    Ok(references)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct AiSessionModelSelectionCapabilities {
    pub select_model_at_create: bool,
    pub select_provider_at_create: bool,
    pub select_model_at_resume: bool,
    pub select_provider_at_resume: bool,
    pub switch_model_within_provider: bool,
    pub switch_provider_during_session: bool,
    pub stable_identity: bool,
    /// Compatibility for v0.0.78: absence keeps entity-only negotiation.
    #[serde(default, deserialize_with = "deserialize_ai_session_builtin_providers")]
    pub builtin_providers: Vec<AiSessionBuiltinProvider>,
}

fn deserialize_ai_session_builtin_providers<'de, D>(
    deserializer: D,
) -> Result<Vec<AiSessionBuiltinProvider>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(normalize_ai_session_builtin_providers(value.as_ref()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiSessionSubscriptionOperation {
    Status,
    Login,
    CancelLogin,
    Logout,
    Models,
    Usage,
    Notifications,
}

impl AiSessionSubscriptionOperation {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Status => "status",
            Self::Login => "login",
            Self::CancelLogin => "cancelLogin",
            Self::Logout => "logout",
            Self::Models => "models",
            Self::Usage => "usage",
            Self::Notifications => "notifications",
        }
    }
}

pub fn normalize_ai_session_model_selection_capabilities(
    capability: &AiSessionProviderCapability,
) -> AiSessionModelSelectionCapabilities {
    capability.model_selection.clone().unwrap_or_default()
}

pub fn normalize_ai_session_subscription_capabilities(
    capability: &AiSessionProviderCapability,
) -> AiSessionSubscriptionCapabilities {
    capability.subscription.clone().unwrap_or_default()
}

pub fn supports_ai_session_builtin_model_provider(
    capability: &AiSessionProviderCapability,
    provider: AiSessionBuiltinProvider,
) -> bool {
    normalize_ai_session_model_selection_capabilities(capability)
        .builtin_providers
        .contains(&provider)
}

pub fn supports_ai_session_subscription_operation(
    capability: &AiSessionProviderCapability,
    operation: AiSessionSubscriptionOperation,
) -> bool {
    let subscription = normalize_ai_session_subscription_capabilities(capability);
    match operation {
        AiSessionSubscriptionOperation::Login => !subscription.login_interactions.is_empty(),
        AiSessionSubscriptionOperation::Status => subscription.status,
        AiSessionSubscriptionOperation::CancelLogin => subscription.cancel_login,
        AiSessionSubscriptionOperation::Logout => subscription.logout,
        AiSessionSubscriptionOperation::Models => subscription.models,
        AiSessionSubscriptionOperation::Usage => subscription.usage,
        AiSessionSubscriptionOperation::Notifications => subscription.notifications,
    }
}

pub fn supports_ai_session_subscription_login_interaction(
    capability: &AiSessionProviderCapability,
    interaction: AiSessionSubscriptionLoginInteraction,
) -> bool {
    normalize_ai_session_subscription_capabilities(capability)
        .login_interactions
        .contains(&interaction)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionReasoningEffortCapabilities {
    pub select_at_create: bool,
    pub update_during_session: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionHierarchyCapabilities {
    pub subagents: bool,
    #[serde(default)]
    pub next_input_suggestion: bool,
    #[serde(default, deserialize_with = "deserialize_true_only_capability")]
    pub resource_mentions: bool,
    #[serde(default, deserialize_with = "deserialize_true_only_capability")]
    pub browser_target_mentions: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiEnvelope<T> {
    pub data: T,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiErrorEnvelope {
    pub error: ApiError,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiError {
    pub code: String,
    pub message: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn minimal_provider_capability() -> Value {
        serde_json::json!({
            "agent": "codex",
            "actions": {
                "create": true,
                "send": true,
                "queue": true,
                "steer": true,
                "interrupt": true,
                "archive": true,
                "delete": true,
                "fork": true,
                "rename": true,
                "approvalDecisions": []
            },
            "permissionModes": [],
            "timeline": { "sessionRead": true, "turnRead": true, "liveItems": true }
        })
    }

    #[test]
    fn capability_document_uses_camel_case_and_existing_protocol_version() {
        let value =
            serde_json::to_value(ControlledInstanceCapabilities::default()).expect("serializes");
        assert_eq!(value["features"]["appRuntime"], false);
        assert_eq!(value["features"]["aiSessionCreationMentions"], false);
        assert_eq!(
            value["features"]["instanceShell"]["protocolVersion"],
            crate::INSTANCE_SHELL_PROTOCOL_VERSION
        );
        assert_eq!(
            value["features"]["thMiniApps"],
            serde_json::json!({
                "protocolVersion": crate::TH_MINI_APP_PROTOCOL_VERSION,
                "renderers": [],
                "engines": [],
                "bridge": {
                    "invoke": false,
                    "cancel": false,
                    "catalog": false
                },
                "surfaces": {
                    "widget": false
                },
                "agentTools": false
            })
        );
        assert!(value["features"].get("aiSessionTimeline").is_some());
        assert!(value["features"].get("thMiniAppDebug").is_none());
    }

    #[test]
    fn creation_mentions_capability_is_additive_and_opt_in() {
        let mut legacy_value = serde_json::to_value(ControlledInstanceCapabilities::default())
            .expect("default capabilities");
        legacy_value["features"]["aiSessionWorkspaceSelection"] = serde_json::json!(true);
        let legacy: ControlledInstanceCapabilities =
            serde_json::from_value(legacy_value).expect("legacy capabilities");
        assert!(!legacy.features.ai_session_creation_mentions);

        let mut current_value = serde_json::to_value(ControlledInstanceCapabilities::default())
            .expect("default capabilities");
        current_value["features"]["aiSessionWorkspaceSelection"] = serde_json::json!(true);
        current_value["features"]["aiSessionCreationMentions"] = serde_json::json!(true);
        let current: ControlledInstanceCapabilities =
            serde_json::from_value(current_value).expect("current capabilities");
        assert!(current.features.ai_session_creation_mentions);
    }

    #[test]
    fn missing_trigger_capabilities_disable_only_trigger_features() {
        let mut legacy_value = serde_json::to_value(ControlledInstanceCapabilities::default())
            .expect("default capabilities");
        legacy_value["features"]
            .as_object_mut()
            .expect("features object")
            .remove("triggers");
        legacy_value["features"]["tty"] = serde_json::json!(true);

        let legacy: ControlledInstanceCapabilities =
            serde_json::from_value(legacy_value).expect("legacy capabilities without triggers");
        assert!(legacy.features.tty);
        assert_eq!(legacy.features.triggers, TriggerCapabilities::default());
    }

    #[test]
    fn partial_trigger_capabilities_default_missing_fields_to_false() {
        let mut value = serde_json::to_value(ControlledInstanceCapabilities::default())
            .expect("default capabilities");
        value["features"]["triggers"] = serde_json::json!({ "templates": true });

        let capabilities: ControlledInstanceCapabilities =
            serde_json::from_value(value).expect("partial trigger capabilities");
        assert!(capabilities.features.triggers.templates);
        assert!(!capabilities.features.triggers.session_triggers);
        assert!(!capabilities.features.triggers.revisioned_events);
    }

    #[test]
    fn future_trigger_capability_fields_are_ignored_without_enabling_known_domains() {
        let mut value = serde_json::to_value(ControlledInstanceCapabilities::default())
            .expect("default capabilities");
        value["features"]["triggers"] = serde_json::json!({
            "sessionTriggers": true,
            "revisionedEvents": true,
            "futureTriggerCapability": true
        });

        let capabilities: ControlledInstanceCapabilities =
            serde_json::from_value(value).expect("future capability fields");
        assert!(capabilities.features.triggers.session_triggers);
        assert!(capabilities.features.triggers.revisioned_events);
        assert!(!capabilities.features.triggers.script);
    }

    #[test]
    fn malformed_th_mini_app_debug_capability_disables_only_its_domain() {
        let mut value = serde_json::to_value(ControlledInstanceCapabilities::default())
            .expect("default serializes");
        value["features"]["tty"] = serde_json::json!(true);
        value["features"]["thMiniAppDebug"] =
            serde_json::json!({ "protocolVersion": "not-a-date" });
        let document: ControlledInstanceCapabilities =
            serde_json::from_value(value).expect("malformed additive domain is ignored");
        assert!(document.features.tty);
        assert_eq!(document.features.th_mini_app_debug, None);
    }

    #[test]
    fn hierarchy_capabilities_default_next_input_suggestions_to_false() {
        let legacy: AiSessionHierarchyCapabilities =
            serde_json::from_value(serde_json::json!({ "subagents": true })).expect("legacy");
        assert!(legacy.subagents);
        assert!(!legacy.next_input_suggestion);
        assert!(!legacy.resource_mentions);
        let current: AiSessionHierarchyCapabilities = serde_json::from_value(serde_json::json!({
            "subagents": true,
            "nextInputSuggestion": true,
            "resourceMentions": true
        }))
        .expect("current");
        assert!(current.next_input_suggestion);
        assert!(current.resource_mentions);
        let malformed: AiSessionHierarchyCapabilities = serde_json::from_value(serde_json::json!({
            "subagents": true,
            "nextInputSuggestion": true,
            "resourceMentions": "yes"
        }))
        .expect("malformed resource capability is isolated");
        assert!(malformed.subagents);
        assert!(malformed.next_input_suggestion);
        assert!(!malformed.resource_mentions);
    }

    #[test]
    fn side_chat_capability_is_additive_and_malformed_values_fail_closed() {
        let legacy: AiSessionProviderActions = serde_json::from_value(serde_json::json!({
            "approvalDecisions": [],
            "create": true,
            "send": true,
            "queue": false,
            "steer": false,
            "interrupt": true,
            "archive": true,
            "delete": true,
            "fork": true,
            "rename": false
        }))
        .expect("legacy actions");
        assert_eq!(legacy.side_chat, None);

        let supported: AiSessionProviderActions = serde_json::from_value(serde_json::json!({
            "approvalDecisions": [],
            "create": true,
            "send": true,
            "queue": false,
            "steer": false,
            "interrupt": true,
            "archive": true,
            "delete": true,
            "fork": true,
            "rename": false,
            "sideChat": { "ephemeral": true, "futureMode": "persistent" }
        }))
        .expect("supported actions");
        assert_eq!(
            supported.side_chat,
            Some(AiSessionSideChatCapabilities { ephemeral: true })
        );

        let malformed: AiSessionProviderActions = serde_json::from_value(serde_json::json!({
            "approvalDecisions": [],
            "create": true,
            "send": true,
            "queue": false,
            "steer": false,
            "interrupt": true,
            "archive": true,
            "delete": true,
            "fork": true,
            "rename": false,
            "sideChat": { "ephemeral": "yes" }
        }))
        .expect("malformed additive field must not reject actions");
        assert_eq!(malformed.side_chat, None);
        assert!(malformed.fork);
    }

    #[test]
    fn build_info_omits_unset_optional_fields() {
        let value =
            serde_json::to_value(BuildInfo::for_controlled_instance("0.0.46")).expect("serializes");
        assert_eq!(value["component"], "controlled-instance");
        assert_eq!(value["protocolVersion"], CONTROL_PLANE_PROTOCOL_VERSION);
        assert!(value.get("imageRef").is_none());
    }

    #[test]
    fn capability_document_accepts_future_provider_fields_without_changing_native_actions() {
        let mut document =
            serde_json::to_value(ControlledInstanceCapabilities::default()).expect("serializes");
        document["futureRoot"] = serde_json::json!({ "ignored": true });
        let features = document["features"]
            .as_object_mut()
            .expect("feature capabilities");
        features.insert(
            "futureFeature".into(),
            serde_json::json!({ "ignored": true }),
        );
        features.insert(
            "aiSessionProviders".into(),
            serde_json::json!([
                {
                    "agent": "codex",
                    "actions": {
                        "create": true, "send": true, "queue": true, "steer": true,
                        "interrupt": true, "archive": true, "delete": true, "fork": true,
                        "rename": true, "approvalDecisions": ["allow", "deny", "skip"]
                    },
                    "permissionModes": ["ask", "auto-review", "full-access"],
                    "timeline": { "sessionRead": true, "turnRead": true, "liveItems": true }
                },
                {
                    "agent": "future-agent",
                    "actions": {
                        "create": true, "send": true, "queue": false, "steer": false,
                        "interrupt": true, "archive": false, "historyResume": true,
                        "delete": false, "fork": false, "rename": false,
                        "approvalDecisions": ["allow", "deny"], "futureAction": "ignored"
                    },
                    "permissionModes": [],
                    "timeline": {
                        "sessionRead": true, "turnRead": true, "liveItems": true,
                        "futureTimelineField": true
                    },
                    "futureCapability": { "ignored": true }
                }
            ]),
        );

        let parsed: ControlledInstanceCapabilities =
            serde_json::from_value(document).expect("future provider document parses");
        assert_eq!(parsed.features.ai_session_providers.len(), 2);
        assert_eq!(parsed.features.ai_session_providers[0].agent, "codex");
        assert!(parsed.features.ai_session_providers[0].actions.create);
        assert_eq!(
            parsed.features.ai_session_providers[1].agent,
            "future-agent"
        );
        assert_eq!(
            parsed.features.ai_session_providers[1]
                .actions
                .history_resume,
            Some(true)
        );
        let serialized = serde_json::to_value(parsed).expect("reserializes");
        assert!(serialized["features"].get("futureFeature").is_none());
        assert!(serialized.get("futureRoot").is_none());
    }

    #[test]
    fn provider_mention_capabilities_are_additive_and_optional() {
        let legacy: AiSessionProviderCapability = serde_json::from_value(serde_json::json!({
            "agent": "codex",
            "actions": {
                "create": true,
                "send": true,
                "queue": true,
                "steer": true,
                "interrupt": true,
                "archive": true,
                "delete": true,
                "fork": true,
                "rename": true,
                "approvalDecisions": []
            },
            "permissionModes": [],
            "timeline": { "sessionRead": true, "turnRead": true, "liveItems": true }
        }))
        .expect("legacy provider");
        assert!(legacy.mentions.is_none());

        let current: AiSessionProviderCapability = serde_json::from_value(serde_json::json!({
            "agent": "codex",
            "actions": {
                "create": true,
                "send": true,
                "queue": true,
                "steer": true,
                "interrupt": true,
                "archive": true,
                "delete": true,
                "fork": true,
                "rename": true,
                "approvalDecisions": []
            },
            "permissionModes": [],
            "timeline": { "sessionRead": true, "turnRead": true, "liveItems": true },
            "mentions": {
                "files": true,
                "directories": true,
                "skills": true,
                "plugins": true,
                "apps": true,
                "terminal": true,
                "aiSessions": true,
                "browserTabs": true,
                "references": { "files": true, "directories": true, "terminal": true, "aiSessions": true, "browserTabs": true, "instances": true, "future": true },
                "future": true
            }
        }))
        .expect("current provider");
        assert_eq!(current.mentions, Some(AiSessionMentionCapabilities::all()));

        let serialized = serde_json::to_value(current).expect("serializes");
        assert_eq!(serialized["mentions"]["files"], true);
        assert_eq!(serialized["mentions"]["directories"], true);
        assert_eq!(serialized["mentions"]["skills"], true);
        assert_eq!(serialized["mentions"]["plugins"], true);
        assert_eq!(serialized["mentions"]["apps"], true);
        assert_eq!(serialized["mentions"]["terminal"], true);
        assert_eq!(serialized["mentions"]["aiSessions"], true);
        assert_eq!(serialized["mentions"]["browserTabs"], true);
        assert_eq!(serialized["mentions"]["references"]["files"], true);
        assert_eq!(serialized["mentions"]["references"]["directories"], true);
        assert_eq!(serialized["mentions"]["references"]["terminal"], true);
        assert_eq!(serialized["mentions"]["references"]["aiSessions"], true);
        assert_eq!(serialized["mentions"]["references"]["browserTabs"], true);
        assert_eq!(serialized["mentions"]["references"]["instances"], true);
        let mut legacy = serialized["mentions"].clone();
        legacy["references"]
            .as_object_mut()
            .unwrap()
            .remove("instances");
        let legacy: AiSessionMentionCapabilities = serde_json::from_value(legacy).unwrap();
        assert!(!legacy.references.instances);
        assert!(legacy.references.ai_sessions);
        assert!(serialized["mentions"]["references"].get("future").is_none());
        assert!(serialized["mentions"].get("future").is_none());
    }

    #[test]
    fn malformed_provider_mentions_disable_only_the_mention_domain() {
        let provider: AiSessionProviderCapability = serde_json::from_value(serde_json::json!({
            "agent": "future-agent",
            "actions": {
                "create": true,
                "send": true,
                "queue": true,
                "steer": true,
                "interrupt": true,
                "archive": true,
                "historyResume": true,
                "delete": true,
                "fork": true,
                "rename": true,
                "approvalDecisions": ["allow", "deny"]
            },
            "permissionModes": ["default"],
            "timeline": { "sessionRead": true, "turnRead": true, "liveItems": true },
            "mentions": { "files": "yes", "skills": true }
        }))
        .expect("malformed mentions do not reject the provider");

        assert!(provider.mentions.is_none());
        assert!(provider.actions.create);
        assert_eq!(provider.actions.history_resume, Some(true));
        assert_eq!(provider.permission_modes, vec!["default"]);
        assert!(provider.timeline.live_items);
    }

    #[test]
    fn malformed_provider_resource_mentions_disable_only_that_category() {
        let provider: AiSessionProviderCapability = serde_json::from_value(serde_json::json!({
            "agent": "codex",
            "actions": {
                "create": true,
                "send": true,
                "queue": true,
                "steer": true,
                "interrupt": true,
                "archive": true,
                "delete": true,
                "fork": true,
                "rename": true,
                "approvalDecisions": []
            },
            "permissionModes": ["default"],
            "timeline": { "sessionRead": true, "turnRead": true, "liveItems": true },
            "mentions": {
                "files": true,
                "terminal": "yes",
                "aiSessions": true,
                "references": {
                    "files": true,
                    "directories": true,
                    "terminal": "yes",
                    "aiSessions": true
                }
            }
        }))
        .expect("malformed resource mentions do not reject the provider");

        let mentions = provider.mentions.expect("mentions");
        assert!(mentions.files);
        assert!(!mentions.terminal);
        assert!(mentions.ai_sessions);
        assert!(mentions.references.files);
        assert!(mentions.references.directories);
        assert!(!mentions.references.terminal);
        assert!(mentions.references.ai_sessions);
    }

    #[test]
    fn malformed_provider_mention_references_disable_only_reference_binding() {
        let provider: AiSessionProviderCapability = serde_json::from_value(serde_json::json!({
            "agent": "claude",
            "actions": {
                "create": true,
                "send": true,
                "queue": true,
                "steer": true,
                "interrupt": true,
                "archive": true,
                "delete": true,
                "fork": true,
                "rename": true,
                "approvalDecisions": []
            },
            "permissionModes": [],
            "timeline": { "sessionRead": true, "turnRead": false, "liveItems": false },
            "mentions": {
                "files": true,
                "directories": true,
                "references": { "files": "yes", "directories": true }
            }
        }))
        .expect("malformed references do not reject mentions");

        let mentions = provider.mentions.expect("mentions");
        assert!(mentions.files);
        assert!(mentions.directories);
        assert!(!mentions.references.files);
        assert!(!mentions.references.directories);
    }

    #[test]
    fn malformed_subscription_operations_disable_only_themselves() {
        let mut document = minimal_provider_capability();
        document["subscription"] = serde_json::json!({
            "status": "yes",
            "loginInteractions": [" browser ", "device-code", "browser", 42, "future", "device-code"],
            "cancelLogin": true,
            "logout": "yes",
            "models": false,
            "usage": true,
            "notifications": null,
            "future": true
        });

        let provider: AiSessionProviderCapability =
            serde_json::from_value(document).expect("malformed operations do not reject provider");
        assert!(provider.actions.create);
        assert_eq!(
            provider.subscription,
            Some(AiSessionSubscriptionCapabilities {
                status: false,
                login_interactions: vec![
                    AiSessionSubscriptionLoginInteraction::Browser,
                    AiSessionSubscriptionLoginInteraction::DeviceCode,
                ],
                cancel_login: true,
                logout: false,
                models: false,
                usage: true,
                notifications: false,
            })
        );

        let subscription: AiSessionSubscriptionCapabilities =
            serde_json::from_value(serde_json::json!({
                "status": "yes",
                "loginInteractions": "browser",
                "cancelLogin": true,
                "future": true
            }))
            .expect("direct subscription parsing is field tolerant");
        assert!(!subscription.status);
        assert!(subscription.login_interactions.is_empty());
        assert!(subscription.cancel_login);
    }

    #[test]
    fn malformed_subscription_documents_close_only_the_subscription_domain() {
        for malformed in [
            serde_json::json!(null),
            serde_json::json!("enabled"),
            serde_json::json!([]),
            serde_json::json!(42),
        ] {
            let mut document = minimal_provider_capability();
            document["subscription"] = malformed;
            let provider: AiSessionProviderCapability = serde_json::from_value(document)
                .expect("malformed subscription does not reject provider");
            assert!(provider.subscription.is_none());
            assert!(provider.actions.send);
        }

        let mut document = minimal_provider_capability();
        document["subscription"] = serde_json::json!({ "futureOperation": true });
        let provider: AiSessionProviderCapability =
            serde_json::from_value(document).expect("unknown operations are ignored");
        assert_eq!(
            provider.subscription,
            Some(AiSessionSubscriptionCapabilities::default())
        );

        let legacy: AiSessionProviderCapability =
            serde_json::from_value(minimal_provider_capability()).expect("legacy provider");
        assert!(legacy.subscription.is_none());
    }

    #[test]
    fn builtin_provider_capabilities_are_normalized_per_source() {
        let mut document = minimal_provider_capability();
        document["modelSelection"] = serde_json::json!({
            "selectModelAtCreate": true,
            "builtinProviders": ["unknown", "openai", "openai", 42, "future"],
            "future": true
        });
        let provider: AiSessionProviderCapability =
            serde_json::from_value(document).expect("known built-in provider");
        let selection = provider.model_selection.expect("model selection");
        assert!(selection.select_model_at_create);
        assert_eq!(
            selection.builtin_providers,
            vec![AiSessionBuiltinProvider::OpenAi]
        );

        let mut malformed = minimal_provider_capability();
        malformed["modelSelection"] = serde_json::json!({
            "selectModelAtCreate": true,
            "builtinProviders": 42
        });
        let provider: AiSessionProviderCapability =
            serde_json::from_value(malformed).expect("malformed built-in sources fail closed");
        let selection = provider
            .model_selection
            .expect("legacy selection remains available");
        assert!(selection.select_model_at_create);
        assert!(selection.builtin_providers.is_empty());

        let mut string_query = minimal_provider_capability();
        string_query["modelSelection"] = serde_json::json!({
            "builtinProviders": "openai,unknown,openai"
        });
        let provider: AiSessionProviderCapability =
            serde_json::from_value(string_query).expect("comma-separated query");
        assert_eq!(
            provider
                .model_selection
                .expect("model selection")
                .builtin_providers,
            vec![AiSessionBuiltinProvider::OpenAi]
        );

        let mut legacy = minimal_provider_capability();
        legacy["modelSelection"] = serde_json::json!({ "selectModelAtCreate": true });
        let provider: AiSessionProviderCapability =
            serde_json::from_value(legacy).expect("legacy model selection");
        let selection = provider.model_selection.expect("model selection");
        assert!(selection.select_model_at_create);
        assert!(selection.builtin_providers.is_empty());
    }

    #[test]
    fn subscription_and_builtin_capability_queries_match_ts_semantics() {
        let legacy: AiSessionProviderCapability =
            serde_json::from_value(minimal_provider_capability()).expect("legacy provider");
        assert_eq!(
            normalize_ai_session_model_selection_capabilities(&legacy),
            AiSessionModelSelectionCapabilities::default()
        );
        assert_eq!(
            normalize_ai_session_subscription_capabilities(&legacy),
            AiSessionSubscriptionCapabilities::default()
        );
        assert!(!supports_ai_session_builtin_model_provider(
            &legacy,
            AiSessionBuiltinProvider::OpenAi
        ));
        assert!(!supports_ai_session_subscription_operation(
            &legacy,
            AiSessionSubscriptionOperation::Login
        ));

        let mut document = minimal_provider_capability();
        document["modelSelection"] = serde_json::json!({
            "builtinProviders": ["unknown", "openai", "openai", 42],
            "future": true
        });
        document["subscription"] = serde_json::json!({
            "status": true,
            "loginInteractions": ["unknown", "browser", "browser", 42, "device-code"],
            "cancelLogin": true,
            "logout": true,
            "models": true,
            "usage": false,
            "notifications": true,
            "future": true
        });
        let capability: AiSessionProviderCapability =
            serde_json::from_value(document).expect("current provider");
        assert!(supports_ai_session_builtin_model_provider(
            &capability,
            AiSessionBuiltinProvider::OpenAi
        ));
        assert!(supports_ai_session_subscription_operation(
            &capability,
            AiSessionSubscriptionOperation::Status
        ));
        assert!(supports_ai_session_subscription_operation(
            &capability,
            AiSessionSubscriptionOperation::Login
        ));
        assert!(supports_ai_session_subscription_operation(
            &capability,
            AiSessionSubscriptionOperation::CancelLogin
        ));
        assert!(supports_ai_session_subscription_operation(
            &capability,
            AiSessionSubscriptionOperation::Logout
        ));
        assert!(supports_ai_session_subscription_operation(
            &capability,
            AiSessionSubscriptionOperation::Models
        ));
        assert!(!supports_ai_session_subscription_operation(
            &capability,
            AiSessionSubscriptionOperation::Usage
        ));
        assert!(supports_ai_session_subscription_operation(
            &capability,
            AiSessionSubscriptionOperation::Notifications
        ));
        assert!(supports_ai_session_subscription_login_interaction(
            &capability,
            AiSessionSubscriptionLoginInteraction::DeviceCode
        ));
        assert!(supports_ai_session_subscription_login_interaction(
            &capability,
            AiSessionSubscriptionLoginInteraction::Browser
        ));

        let mut browser_only = minimal_provider_capability();
        browser_only["subscription"] = serde_json::json!({
            "status": true,
            "loginInteractions": ["browser"]
        });
        let browser_only: AiSessionProviderCapability =
            serde_json::from_value(browser_only).expect("browser-only provider");
        assert!(supports_ai_session_subscription_operation(
            &browser_only,
            AiSessionSubscriptionOperation::Login
        ));
        assert!(!supports_ai_session_subscription_login_interaction(
            &browser_only,
            AiSessionSubscriptionLoginInteraction::DeviceCode
        ));
        assert!(!supports_ai_session_subscription_operation(
            &browser_only,
            AiSessionSubscriptionOperation::CancelLogin
        ));
    }
}

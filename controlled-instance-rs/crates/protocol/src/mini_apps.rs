use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const MINI_APP_PROTOCOL_VERSION: &str = "2026-11-26";
pub const MINI_APP_BRIDGE_SESSION_TTL_MS: u64 = 30 * 60 * 1_000;
pub const MINI_APP_BRIDGE_FILE_MAX_BYTES: u64 = 1024 * 1024;
pub const MINI_APP_SCRIPT_DEFAULT_TIMEOUT_MS: u64 = 30_000;
pub const MINI_APP_SCRIPT_MAX_TIMEOUT_MS: u64 = 15 * 60_000;
pub const MINI_APP_SCRIPT_DEFAULT_MAX_OUTPUT_BYTES: u64 = 1024 * 1024;
pub const MINI_APP_SCRIPT_MAX_OUTPUT_BYTES: u64 = 16 * 1024 * 1024;
pub const MINI_APP_SCRIPT_MAX_CONCURRENT_RUNS: usize = 2;
pub const MINI_APP_SCRIPT_RUN_RETENTION_MS: u64 = 60 * 60 * 1_000;

pub const MINI_APP_BRIDGE_CAPABILITY_FILE_READ: &str = "workspace.file.read";
pub const MINI_APP_BRIDGE_CAPABILITY_AI_SESSION_READ: &str = "ai-session.read";
pub const MINI_APP_BRIDGE_CAPABILITY_AI_SESSION_CREATE: &str = "ai-session.create";
pub const MINI_APP_BRIDGE_CAPABILITY_SCRIPT_EXECUTE: &str = "script.execute";

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MiniAppBridgeCapabilities {
    #[serde(default)]
    pub file_read: bool,
    #[serde(default)]
    pub ai_session_read: bool,
    #[serde(default)]
    pub ai_session_create: bool,
    #[serde(default)]
    pub script_execute: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MiniAppCapabilities {
    pub protocol_version: String,
    #[serde(default)]
    pub renderers: Vec<String>,
    #[serde(default)]
    pub bridge: MiniAppBridgeCapabilities,
}

impl Default for MiniAppCapabilities {
    fn default() -> Self {
        Self::unsupported()
    }
}

impl MiniAppCapabilities {
    pub fn unsupported() -> Self {
        Self {
            protocol_version: MINI_APP_PROTOCOL_VERSION.to_string(),
            renderers: Vec::new(),
            bridge: MiniAppBridgeCapabilities::default(),
        }
    }

    pub fn supported() -> Self {
        Self::supported_with_scripts(false)
    }

    pub fn supported_with_scripts(script_execute: bool) -> Self {
        Self {
            protocol_version: MINI_APP_PROTOCOL_VERSION.to_string(),
            renderers: vec!["web".to_string()],
            bridge: MiniAppBridgeCapabilities {
                file_read: true,
                ai_session_read: true,
                ai_session_create: true,
                script_execute,
            },
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MiniAppBridgeErrorCode {
    BridgeSessionNotFound,
    BridgeSessionExpired,
    BridgeSessionConflict,
    BridgeCapabilityDenied,
    BridgeRevisionMismatch,
    BridgePackageMismatch,
    BridgeWorkspaceUnavailable,
    BridgePathForbidden,
    BridgeFileNotFound,
    BridgeFileNotRegular,
    BridgeFileTooLarge,
    BridgeFileNotUtf8,
    BridgeAiSessionNotFound,
    BridgeAiSessionForbidden,
    BridgeAiSessionCreateFailed,
    BridgeScriptNotFound,
    BridgeScriptInputInvalid,
    BridgeScriptBusy,
    BridgeScriptRunNotFound,
    BridgeScriptRunConflict,
    BridgeScriptUnavailable,
}

impl MiniAppBridgeErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::BridgeSessionNotFound => "bridge_session_not_found",
            Self::BridgeSessionExpired => "bridge_session_expired",
            Self::BridgeSessionConflict => "bridge_session_conflict",
            Self::BridgeCapabilityDenied => "bridge_capability_denied",
            Self::BridgeRevisionMismatch => "bridge_revision_mismatch",
            Self::BridgePackageMismatch => "bridge_package_mismatch",
            Self::BridgeWorkspaceUnavailable => "bridge_workspace_unavailable",
            Self::BridgePathForbidden => "bridge_path_forbidden",
            Self::BridgeFileNotFound => "bridge_file_not_found",
            Self::BridgeFileNotRegular => "bridge_file_not_regular",
            Self::BridgeFileTooLarge => "bridge_file_too_large",
            Self::BridgeFileNotUtf8 => "bridge_file_not_utf8",
            Self::BridgeAiSessionNotFound => "bridge_ai_session_not_found",
            Self::BridgeAiSessionForbidden => "bridge_ai_session_forbidden",
            Self::BridgeAiSessionCreateFailed => "bridge_ai_session_create_failed",
            Self::BridgeScriptNotFound => "bridge_script_not_found",
            Self::BridgeScriptInputInvalid => "bridge_script_input_invalid",
            Self::BridgeScriptBusy => "bridge_script_busy",
            Self::BridgeScriptRunNotFound => "bridge_script_run_not_found",
            Self::BridgeScriptRunConflict => "bridge_script_run_conflict",
            Self::BridgeScriptUnavailable => "bridge_script_unavailable",
        }
    }
}

/// Private binding shared by Control Plane, node-agent, and this instance.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeBinding {
    pub session_id: String,
    pub actor_ref: String,
    pub app_id: String,
    pub view_id: String,
    pub revision: u64,
    pub frontend_digest: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instance_digest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub story_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeSession {
    pub id: String,
    pub instance_id: String,
    pub app_id: String,
    pub view_id: String,
    pub revision: u64,
    pub frontend_digest: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instance_digest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub story_id: Option<String>,
    pub capabilities: MiniAppBridgeCapabilities,
    pub workspace_id: String,
    pub expires_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeCloseResult {
    pub closed: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum MiniAppBridgeFileEncoding {
    #[default]
    Utf8,
    Base64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeFileReadInput {
    pub path: String,
    #[serde(default)]
    pub encoding: MiniAppBridgeFileEncoding,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeFileReadResult {
    pub path: String,
    pub encoding: MiniAppBridgeFileEncoding,
    pub content: String,
    pub size_bytes: u64,
    pub digest: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgePagination {
    pub page: u64,
    pub page_size: u64,
    pub total_items: u64,
    pub total_pages: u64,
    pub has_more: bool,
}

fn default_page() -> u64 {
    1
}

fn default_page_size() -> u64 {
    20
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeAiSessionListInput {
    #[serde(default = "default_page")]
    pub page: u64,
    #[serde(default = "default_page_size")]
    pub page_size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeAiSessionSummary {
    pub id: String,
    pub agent: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub story_id: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeAiSessionListResult {
    pub sessions: Vec<MiniAppBridgeAiSessionSummary>,
    pub pagination: MiniAppBridgePagination,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeAiSessionReadInput {
    pub session_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeAiSessionTurn {
    pub id: String,
    pub status: String,
    pub phase: String,
    pub started_at: String,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeAiSessionReadResult {
    pub session: MiniAppBridgeAiSessionSummary,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    pub turns: Vec<MiniAppBridgeAiSessionTurn>,
}

fn default_turn_page_size() -> u64 {
    50
}

fn default_max_text_chars() -> u64 {
    8_000
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeAiSessionTurnReadInput {
    pub session_id: String,
    pub turn_id: String,
    #[serde(default = "default_page")]
    pub page: u64,
    #[serde(default = "default_turn_page_size")]
    pub page_size: u64,
    #[serde(default = "default_max_text_chars")]
    pub max_text_chars: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MiniAppBridgeAiSessionItem {
    pub id: String,
    #[serde(rename = "type")]
    pub item_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeAiSessionTurnReadResult {
    pub session_id: String,
    pub turn_id: String,
    pub items: Vec<MiniAppBridgeAiSessionItem>,
    pub pagination: MiniAppBridgePagination,
}

fn default_create_agent() -> String {
    "codex".to_string()
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum MiniAppBridgePermissionMode {
    #[default]
    Ask,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MiniAppBridgeReasoningEffort {
    #[serde(rename = "none")]
    NoEffort,
    Minimal,
    Low,
    Medium,
    High,
    Xhigh,
    Max,
    Ultra,
}

impl MiniAppBridgeReasoningEffort {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NoEffort => "none",
            Self::Minimal => "minimal",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Xhigh => "xhigh",
            Self::Max => "max",
            Self::Ultra => "ultra",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeModelSelection {
    pub model_entity_id: String,
    pub model_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_upstream_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeAiSessionCreateInput {
    pub client_request_id: String,
    pub message: String,
    #[serde(default = "default_create_agent")]
    pub agent: String,
    #[serde(default)]
    pub permission_mode: MiniAppBridgePermissionMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_selection: Option<MiniAppBridgeModelSelection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<MiniAppBridgeReasoningEffort>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeAiSessionCreateResult {
    pub disposition: String,
    pub ai_session_id: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum MiniAppScriptRunStatus {
    Running,
    Succeeded,
    Failed,
    TimedOut,
    Cancelled,
    OutputTooLarge,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MiniAppScriptRunErrorCode {
    ScriptFailed,
    ScriptOutputInvalid,
    ScriptTimeout,
    ScriptOutputTooLarge,
    ScriptCancelled,
    ScriptIsolationUnavailable,
}

impl MiniAppScriptRunErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ScriptFailed => "script_failed",
            Self::ScriptOutputInvalid => "script_output_invalid",
            Self::ScriptTimeout => "script_timeout",
            Self::ScriptOutputTooLarge => "script_output_too_large",
            Self::ScriptCancelled => "script_cancelled",
            Self::ScriptIsolationUnavailable => "script_isolation_unavailable",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppScriptRunError {
    pub code: MiniAppScriptRunErrorCode,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeScriptExecuteInput {
    pub client_request_id: String,
    pub script_id: String,
    pub input: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppBridgeScriptRunInput {
    pub run_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MiniAppScriptRun {
    pub run_id: String,
    pub client_request_id: String,
    pub app_id: String,
    pub revision: u64,
    pub frontend_digest: String,
    pub instance_digest: String,
    pub script_id: String,
    pub status: MiniAppScriptRunStatus,
    pub started_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<MiniAppScriptRunError>,
    pub stdout: String,
    pub stderr: String,
    pub output_bytes: u64,
    pub output_truncated: bool,
}

/// Additive parsing must not invalidate the surrounding capability document.
pub fn deserialize_mini_app_capabilities<'de, D>(
    deserializer: D,
) -> Result<MiniAppCapabilities, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Value::deserialize(deserializer)?;
    Ok(normalize_mini_app_capabilities(value))
}

fn normalize_mini_app_capabilities(value: Value) -> MiniAppCapabilities {
    let Ok(capabilities) = serde_json::from_value::<MiniAppCapabilities>(value) else {
        return MiniAppCapabilities::unsupported();
    };
    if !valid_protocol_date(&capabilities.protocol_version)
        || capabilities
            .renderers
            .iter()
            .any(|renderer| renderer != "web")
    {
        return MiniAppCapabilities::unsupported();
    }
    capabilities
}

fn valid_protocol_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_mini_app_capability_disables_only_its_domain() {
        let mut value = serde_json::to_value(crate::ControlledInstanceCapabilities::default())
            .expect("default serializes");
        value["features"]["tty"] = serde_json::json!(true);
        value["features"]["miniApps"] = serde_json::json!({
            "protocolVersion": "2026-11-26",
            "renderers": "web"
        });
        let document: crate::ControlledInstanceCapabilities =
            serde_json::from_value(value).expect("malformed additive domain is ignored");
        assert!(document.features.tty);
        assert_eq!(document.features.mini_apps, MiniAppCapabilities::default());

        let supported: MiniAppCapabilities = serde_json::from_value(serde_json::json!({
            "protocolVersion": MINI_APP_PROTOCOL_VERSION,
            "renderers": ["web"],
            "future": true
        }))
        .expect("current parse");
        assert_eq!(supported.renderers, vec!["web"]);
        assert!(!supported.bridge.script_execute);
    }

    #[test]
    fn mini_app_capability_matches_node_sanitization() {
        for mini_apps in [
            serde_json::json!({ "protocolVersion": "not-a-date", "renderers": ["web"] }),
            serde_json::json!({ "protocolVersion": "2026-11-26", "renderers": ["native"] }),
            serde_json::json!({ "protocolVersion": "2026-11-26", "renderers": ["web", "native"] }),
        ] {
            let mut value = serde_json::to_value(crate::ControlledInstanceCapabilities::default())
                .expect("default serializes");
            value["features"]["tty"] = serde_json::json!(true);
            value["features"]["miniApps"] = mini_apps;
            let document: crate::ControlledInstanceCapabilities =
                serde_json::from_value(value).expect("capability document parses");
            assert!(document.features.tty);
            assert_eq!(
                document.features.mini_apps,
                MiniAppCapabilities::unsupported()
            );
        }

        let mut value = serde_json::to_value(crate::ControlledInstanceCapabilities::default())
            .expect("default serializes");
        value["features"]["miniApps"] = serde_json::json!({
            "protocolVersion": MINI_APP_PROTOCOL_VERSION,
            "renderers": ["web"],
            "bridge": { "fileRead": true, "futureBridge": true },
            "future": true
        });
        let document: crate::ControlledInstanceCapabilities =
            serde_json::from_value(value).expect("additive capability parses");
        assert_eq!(document.features.mini_apps.renderers, vec!["web"]);
        assert!(document.features.mini_apps.bridge.file_read);
        assert!(!document.features.mini_apps.bridge.ai_session_read);
        assert!(!document.features.mini_apps.bridge.script_execute);
    }
}

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub const TH_MINI_APP_PROTOCOL_VERSION: &str = "2026-11-28";
pub const TH_MINI_APP_BACKEND_ABI_VERSION: u64 = 1;
pub const TH_MINI_APP_BRIDGE_SESSION_TTL_MS: u64 = 30 * 60 * 1_000;
pub const TH_MINI_APP_DEFAULT_TIMEOUT_MS: u64 = 30_000;
pub const TH_MINI_APP_MAX_TIMEOUT_MS: u64 = 5 * 60_000;
pub const TH_MINI_APP_DEFAULT_MAX_OUTPUT_BYTES: u64 = 1024 * 1024;
pub const TH_MINI_APP_MAX_OUTPUT_BYTES: u64 = 16 * 1024 * 1024;
pub const TH_MINI_APP_MAX_METHODS: usize = 128;
pub const TH_MINI_APP_MAX_FRONTEND_PAGES: usize = 128;
pub const TH_MINI_APP_MAX_PACKAGE_FILES: usize = 10_000;
pub const TH_MINI_APP_MAX_PACKAGE_FILE_BYTES: u64 = 64 * 1024 * 1024;
pub const TH_MINI_APP_MAX_PACKAGE_BYTES: u64 = 512 * 1024 * 1024;
pub const TH_MINI_APP_STORE_ARCHIVE_CONTENT_TYPE: &str = "application/gzip";
pub const TH_MINI_APP_STORE_INGEST_PATH: &str =
    "/api/internal/node-agent/th-mini-apps/store/ingest";
pub const TH_MINI_APP_STORE_DIGEST_HEADER: &str = "x-th-mini-app-package-digest";
pub const TH_MINI_APP_STORE_SIZE_HEADER: &str = "x-th-mini-app-package-size";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum ThMiniAppCapability {
    #[serde(rename = "storage")]
    Storage,
    #[serde(rename = "workspace.read")]
    WorkspaceRead,
    #[serde(rename = "workspace.write")]
    WorkspaceWrite,
    #[serde(rename = "http.fetch")]
    HttpFetch,
    #[serde(rename = "ai")]
    Ai,
}

impl ThMiniAppCapability {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Storage => "storage",
            Self::WorkspaceRead => "workspace.read",
            Self::WorkspaceWrite => "workspace.write",
            Self::HttpFetch => "http.fetch",
            Self::Ai => "ai",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ThMiniAppMethodEffect {
    Read,
    Write,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppMethodDescriptor {
    pub id: String,
    pub input_schema: Map<String, Value>,
    pub output_schema: Map<String, Value>,
    pub effect: ThMiniAppMethodEffect,
    #[serde(default)]
    pub capabilities: Vec<ThMiniAppCapability>,
    #[serde(default)]
    pub idempotent: bool,
    #[serde(default = "default_method_timeout_ms")]
    pub timeout_ms: u64,
    #[serde(default = "default_method_max_output_bytes")]
    pub max_output_bytes: u64,
}

fn default_method_timeout_ms() -> u64 {
    TH_MINI_APP_DEFAULT_TIMEOUT_MS
}

fn default_method_max_output_bytes() -> u64 {
    TH_MINI_APP_DEFAULT_MAX_OUTPUT_BYTES
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppCapabilityStatus {
    pub capability: ThMiniAppCapability,
    pub available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppBackendStatus {
    pub available: bool,
    pub methods: Vec<ThMiniAppMethodDescriptor>,
    pub capabilities: Vec<ThMiniAppCapabilityStatus>,
}

impl Default for ThMiniAppBackendStatus {
    fn default() -> Self {
        Self {
            available: false,
            methods: Vec::new(),
            capabilities: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppBridgeCapabilities {
    #[serde(default)]
    pub invoke: bool,
    #[serde(default)]
    pub cancel: bool,
    #[serde(default)]
    pub catalog: bool,
}

impl Default for ThMiniAppBridgeCapabilities {
    fn default() -> Self {
        Self {
            invoke: false,
            cancel: false,
            catalog: false,
        }
    }
}

impl ThMiniAppBridgeCapabilities {
    pub fn supported() -> Self {
        Self {
            invoke: true,
            cancel: true,
            catalog: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppExecutorIsolation {
    pub available: bool,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppEngineCapability {
    pub engine: String,
    pub available: bool,
    pub abi_versions: Vec<u64>,
    pub isolation: ThMiniAppExecutorIsolation,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppSurfaceCapabilities {
    #[serde(default)]
    pub widget: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppCapabilities {
    pub protocol_version: String,
    #[serde(default)]
    pub renderers: Vec<String>,
    #[serde(default)]
    pub engines: Vec<ThMiniAppEngineCapability>,
    #[serde(default)]
    pub bridge: ThMiniAppBridgeCapabilities,
    #[serde(default)]
    pub surfaces: ThMiniAppSurfaceCapabilities,
    #[serde(default)]
    pub agent_tools: bool,
}

impl Default for ThMiniAppCapabilities {
    fn default() -> Self {
        Self::unsupported()
    }
}

impl ThMiniAppCapabilities {
    pub fn unsupported() -> Self {
        Self {
            protocol_version: TH_MINI_APP_PROTOCOL_VERSION.to_string(),
            renderers: Vec::new(),
            engines: Vec::new(),
            bridge: ThMiniAppBridgeCapabilities::default(),
            surfaces: ThMiniAppSurfaceCapabilities::default(),
            agent_tools: false,
        }
    }

    pub fn supported(engines: Vec<ThMiniAppEngineCapability>) -> Self {
        Self {
            protocol_version: TH_MINI_APP_PROTOCOL_VERSION.to_string(),
            renderers: vec!["web".to_string()],
            engines,
            bridge: ThMiniAppBridgeCapabilities::supported(),
            surfaces: ThMiniAppSurfaceCapabilities { widget: true },
            agent_tools: true,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ThMiniAppBridgeErrorCode {
    BridgeSessionNotFound,
    BridgeSessionExpired,
    BridgeSessionConflict,
    BridgeCapabilityDenied,
    BridgeRevisionMismatch,
    BridgePackageMismatch,
    BridgeFeatureDisabled,
    BridgeExecutionFailed,
}

impl ThMiniAppBridgeErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::BridgeSessionNotFound => "bridge_session_not_found",
            Self::BridgeSessionExpired => "bridge_session_expired",
            Self::BridgeSessionConflict => "bridge_session_conflict",
            Self::BridgeCapabilityDenied => "bridge_capability_denied",
            Self::BridgeRevisionMismatch => "bridge_revision_mismatch",
            Self::BridgePackageMismatch => "bridge_package_mismatch",
            Self::BridgeFeatureDisabled => "bridge_feature_disabled",
            Self::BridgeExecutionFailed => "bridge_execution_failed",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ThMiniAppErrorCode {
    MethodNotFound,
    InputInvalid,
    OutputInvalid,
    CapabilityUnavailable,
    CapabilityDenied,
    ProviderUnavailable,
    ProviderFailed,
    BackendFailed,
    Timeout,
    Cancelled,
    LimitExceeded,
    ExecutorCrashed,
    BackendInvalid,
    BackendMissingDependency,
    EngineUnavailable,
    VersionMismatch,
    IdempotencyConflict,
    TransportUnavailable,
    FeatureDisabled,
    BridgeRequestFailed,
}

impl ThMiniAppErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::MethodNotFound => "method_not_found",
            Self::InputInvalid => "input_invalid",
            Self::OutputInvalid => "output_invalid",
            Self::CapabilityUnavailable => "capability_unavailable",
            Self::CapabilityDenied => "capability_denied",
            Self::ProviderUnavailable => "provider_unavailable",
            Self::ProviderFailed => "provider_failed",
            Self::BackendFailed => "backend_failed",
            Self::Timeout => "timeout",
            Self::Cancelled => "cancelled",
            Self::LimitExceeded => "limit_exceeded",
            Self::ExecutorCrashed => "executor_crashed",
            Self::BackendInvalid => "backend_invalid",
            Self::BackendMissingDependency => "backend_missing_dependency",
            Self::EngineUnavailable => "engine_unavailable",
            Self::VersionMismatch => "version_mismatch",
            Self::IdempotencyConflict => "idempotency_conflict",
            Self::TransportUnavailable => "transport_unavailable",
            Self::FeatureDisabled => "feature_disabled",
            Self::BridgeRequestFailed => "bridge_request_failed",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppError {
    pub code: ThMiniAppErrorCode,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default)]
    pub retryable: bool,
}

impl ThMiniAppError {
    pub fn new(code: ThMiniAppErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            path: None,
            retryable: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppInvokeOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_request_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppBridgeInvokeInput {
    pub request_id: String,
    pub method: String,
    pub input: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<ThMiniAppInvokeOptions>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppBridgeInvokeResult {
    pub ok: bool,
    pub request_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<ThMiniAppError>,
    #[serde(default)]
    pub replayed: bool,
}

impl ThMiniAppBridgeInvokeResult {
    pub fn success(request_id: String, method: String, result: Value) -> Self {
        Self {
            ok: true,
            request_id,
            method: Some(method),
            result: Some(result),
            error: None,
            replayed: false,
        }
    }

    pub fn failure(request_id: String, method: Option<String>, error: ThMiniAppError) -> Self {
        Self {
            ok: false,
            request_id,
            method,
            result: None,
            error: Some(error),
            replayed: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppBridgeCancelInput {
    pub request_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppBridgeCancelResult {
    pub cancelled: bool,
}

/// Private binding shared by Control Plane, node-agent, and this instance.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppBridgeBinding {
    pub session_id: String,
    pub actor_ref: String,
    pub app_id: String,
    pub view_id: String,
    pub revision: u64,
    pub manifest_digest: String,
    pub frontend_digest: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backend_digest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub story_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppBridgeSession {
    pub id: String,
    pub instance_id: String,
    pub app_id: String,
    pub view_id: String,
    pub revision: u64,
    pub frontend_digest: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub story_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_permissions: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frontend_tools: Option<Vec<String>>,
    pub bridge: ThMiniAppBridgeCapabilities,
    pub backend: ThMiniAppBackendStatus,
    pub expires_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppBridgeCloseResult {
    pub closed: bool,
}

/// Additive parsing must not invalidate the surrounding capability document.
pub fn deserialize_th_mini_app_capabilities<'de, D>(
    deserializer: D,
) -> Result<ThMiniAppCapabilities, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Value::deserialize(deserializer)?;
    Ok(normalize_th_mini_app_capabilities(value))
}

fn normalize_th_mini_app_capabilities(value: Value) -> ThMiniAppCapabilities {
    let Ok(capabilities) = serde_json::from_value::<ThMiniAppCapabilities>(value) else {
        return ThMiniAppCapabilities::unsupported();
    };
    if !valid_protocol_date(&capabilities.protocol_version)
        || capabilities
            .renderers
            .iter()
            .any(|renderer| renderer != "web")
        || capabilities.engines.len() > 32
    {
        return ThMiniAppCapabilities::unsupported();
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
    fn malformed_th_mini_app_capability_disables_only_its_domain() {
        let mut value = serde_json::to_value(crate::ControlledInstanceCapabilities::default())
            .expect("default serializes");
        value["features"]["tty"] = serde_json::json!(true);
        value["features"]["thMiniApps"] = serde_json::json!({
            "protocolVersion": TH_MINI_APP_PROTOCOL_VERSION,
            "renderers": "web"
        });
        let document: crate::ControlledInstanceCapabilities =
            serde_json::from_value(value).expect("malformed additive domain is ignored");
        assert!(document.features.tty);
        assert_eq!(
            document.features.th_mini_apps,
            ThMiniAppCapabilities::default()
        );

        let supported: ThMiniAppCapabilities = serde_json::from_value(serde_json::json!({
            "protocolVersion": TH_MINI_APP_PROTOCOL_VERSION,
            "renderers": ["web"],
            "engines": [{
                "engine": "node",
                "available": true,
                "abiVersions": [1],
                "isolation": { "available": true, "kind": "unshare" }
            }],
            "bridge": { "invoke": true, "cancel": true, "catalog": true },
            "future": true
        }))
        .expect("current parse");
        assert_eq!(supported.renderers, vec!["web"]);
        assert!(supported.bridge.invoke);
        assert_eq!(supported.engines[0].engine, "node");
    }

    #[test]
    fn th_mini_app_capability_matches_node_sanitization() {
        for th_mini_apps in [
            serde_json::json!({ "protocolVersion": "not-a-date", "renderers": ["web"] }),
            serde_json::json!({ "protocolVersion": "2026-11-28", "renderers": ["native"] }),
            serde_json::json!({ "protocolVersion": "2026-11-28", "renderers": ["web", "native"] }),
        ] {
            let mut value = serde_json::to_value(crate::ControlledInstanceCapabilities::default())
                .expect("default serializes");
            value["features"]["tty"] = serde_json::json!(true);
            value["features"]["thMiniApps"] = th_mini_apps;
            let document: crate::ControlledInstanceCapabilities =
                serde_json::from_value(value).expect("capability document parses");
            assert!(document.features.tty);
            assert_eq!(
                document.features.th_mini_apps,
                ThMiniAppCapabilities::unsupported()
            );
        }
    }
}

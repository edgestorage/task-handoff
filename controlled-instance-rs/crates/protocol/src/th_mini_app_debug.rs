use crate::ThMiniAppBridgeInvokeResult;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

pub const TH_MINI_APP_DEBUG_PROTOCOL_VERSION: &str = "2026-11-29";
pub const TH_MINI_APP_DEBUG_PROFILE: &str = "th-mini-app-cdp@1";
pub const TH_MINI_APP_DEBUG_MCP_TOOL: &str = "th_mini_app_debug_access";
pub const TH_MINI_APP_DEBUG_REQUEST_TTL_MS: u64 = 5 * 60_000;
pub const TH_MINI_APP_DEBUG_EXPECTED_CONTROL_PLANE_HEADER: &str =
    "x-task-handoff-th-mini-app-debug-expected-control-plane-id";
pub const TH_MINI_APP_DEBUG_ACCESS_TTL_MS: u64 = 10 * 60_000;
pub const TH_MINI_APP_DEBUG_DEFAULT_WAIT_MS: u64 = 2_000;
pub const TH_MINI_APP_DEBUG_MAX_CDP_MESSAGE_BYTES: usize = 2 * 1024 * 1024;
pub const TH_MINI_APP_DEBUG_TRACE_METHOD: &str = "ThMiniAppDebug.trace";
pub const TH_MINI_APP_DEBUG_MAX_HOST_CALLS: usize = 100;
pub const TH_MINI_APP_DEBUG_MAX_STDERR_LINES: usize = 80;
pub const TH_MINI_APP_DEBUG_MAX_STDERR_BYTES: usize = 32 * 1024;
pub const TH_MINI_APP_DEBUG_MAX_STDERR_LINE_CHARS: usize = 2_000;

const TH_MINI_APP_DEBUG_CDP_ALLOWED_DOMAINS: &[&str] = &[
    "Accessibility",
    "CSS",
    "Console",
    "DOM",
    "DOMSnapshot",
    "DOMStorage",
    "Debugger",
    "Emulation",
    "Input",
    "Inspector",
    "Log",
    "Network",
    "Overlay",
    "Page",
    "Performance",
    "Profiler",
    "Runtime",
    "Schema",
];
const TH_MINI_APP_DEBUG_CDP_DENIED_METHODS: &[&str] = &["Page.navigate"];
const TH_MINI_APP_DEBUG_TRANSPORTS: &[&str] = &["webview", "devtools", "cdp-websocket", "mcp"];

pub fn supports_th_mini_app_debug_cdp_method(input: &str) -> bool {
    let method = input.trim();
    if method.is_empty()
        || method.len() > 240
        || TH_MINI_APP_DEBUG_CDP_DENIED_METHODS.contains(&method)
    {
        return false;
    }
    let Some((domain, command)) = method.split_once('.') else {
        return false;
    };
    if domain.is_empty()
        || command.is_empty()
        || !method
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '.')
    {
        return false;
    }
    TH_MINI_APP_DEBUG_CDP_ALLOWED_DOMAINS.contains(&domain)
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugSessionBinding {
    pub instance_id: String,
    pub app_id: String,
    pub revision: u64,
    pub frontend_digest: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backend_digest: Option<String>,
    pub view_id: String,
    pub bridge_session_id: String,
    pub opening_lease_id: String,
    pub actor_ref: String,
}

/// A debug request exists before an Electron surface, opening lease, Bridge
/// session, view, or host actor does, so it binds only authoritative App data.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugRequestBinding {
    pub instance_id: String,
    pub app_id: String,
    pub revision: u64,
    pub frontend_digest: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backend_digest: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ThMiniAppDebugSessionStatus {
    Requested,
    Opening,
    Ready,
    Failed,
    Expired,
    Revoked,
    Closed,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugSession {
    pub debug_session_ref: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub control_plane_id: Option<String>,
    pub binding: ThMiniAppDebugSessionBinding,
    pub status: ThMiniAppDebugSessionStatus,
    pub created_at: String,
    pub updated_at: String,
    pub expires_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ThMiniAppDebugRequestState {
    Pending,
    Claimed,
    Opening,
    Ready,
    Failed,
    Expired,
    Cancelled,
    Revoked,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugRequest {
    pub request_ref: String,
    pub binding: ThMiniAppDebugRequestBinding,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub control_plane_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_control_plane_id: Option<String>,
    pub state: ThMiniAppDebugRequestState,
    pub created_at: String,
    pub updated_at: String,
    pub expires_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub debug_session_ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_ref: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugAccessReady {
    pub request_ref: String,
    pub debug_session_ref: String,
    pub target_ref: String,
    pub app_id: String,
    pub revision: u64,
    pub cdp_web_socket_url: String,
    pub token: String,
    pub expires_at: String,
    pub protocol_version: String,
    pub profile: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugAccessPending {
    pub request_ref: String,
    pub expires_at: String,
    pub message: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugAccessFailure {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_ref: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugAccessFailed {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_ref: Option<String>,
    #[serde(default)]
    pub retryable: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ThMiniAppDebugAccessResult {
    Ready(ThMiniAppDebugAccessReady),
    Pending(ThMiniAppDebugAccessPending),
    Unsupported(ThMiniAppDebugAccessFailure),
    Denied(ThMiniAppDebugAccessFailure),
    Expired(ThMiniAppDebugAccessFailure),
    Failed(ThMiniAppDebugAccessFailed),
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppDebugClaimInput {
    pub request_ref: String,
    pub host_ref: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugClaimResult {
    pub request_ref: String,
    pub debug_session_ref: String,
    pub binding: ThMiniAppDebugRequestBinding,
    pub expires_at: String,
}

/// Actor identity is derived by the trusted server and is deliberately absent
/// from this activation model.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThMiniAppDebugSessionActivateInput {
    pub request_ref: String,
    pub debug_session_ref: String,
    pub target_ref: String,
    pub view_id: String,
    pub bridge_session_id: String,
    pub opening_lease_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugHostRegistration {
    pub host_token: String,
    pub host_relay_path: String,
    pub expires_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugSessionReady {
    pub debug_session: ThMiniAppDebugSession,
    pub host: ThMiniAppDebugHostRegistration,
    pub cdp_web_socket_url: String,
    pub cdp_token: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugHostResponseError {
    pub code: i64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ThMiniAppDebugHostClientMessage {
    Register {
        debug_session_ref: String,
        target_ref: String,
    },
    Event {
        method: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        params: Option<Value>,
    },
    Response {
        id: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        result: Option<Value>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<ThMiniAppDebugHostResponseError>,
    },
    #[serde(rename = "bridge-request")]
    BridgeRequest { request_id: String, request: Value },
    Close {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ThMiniAppDebugHostServerMessage {
    Ready {
        debug_session_ref: String,
        target_ref: String,
        protocol_version: String,
        profile: String,
    },
    Command {
        id: u64,
        method: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        params: Option<Value>,
    },
    #[serde(rename = "bridge-response")]
    BridgeResponse {
        request_id: String,
        response: Value,
    },
    Trace {
        trace: ThMiniAppDebugInvocationTrace,
    },
    Revoked {
        code: String,
        message: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugCapabilities {
    pub protocol_version: String,
    #[serde(default)]
    pub supported: bool,
    #[serde(default)]
    pub transports: Vec<String>,
    #[serde(default)]
    pub profiles: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_tool: Option<String>,
}

impl ThMiniAppDebugCapabilities {
    fn is_well_formed(&self) -> bool {
        is_protocol_date(&self.protocol_version)
            && self.transports.len() <= 16
            && self
                .transports
                .iter()
                .all(|transport| TH_MINI_APP_DEBUG_TRANSPORTS.contains(&transport.as_str()))
            && self.profiles.len() <= 8
            && self
                .profiles
                .iter()
                .all(|profile| profile == TH_MINI_APP_DEBUG_PROFILE)
            && self
                .mcp_tool
                .as_deref()
                .map_or(true, |tool| tool == TH_MINI_APP_DEBUG_MCP_TOOL)
    }
}

/// Additive compatibility: an absent or malformed debug capability disables
/// only this domain and must not invalidate the surrounding instance document.
pub fn deserialize_th_mini_app_debug_capabilities<'de, D>(
    deserializer: D,
) -> Result<Option<ThMiniAppDebugCapabilities>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Value::deserialize(deserializer)?;
    if value.is_null() {
        return Ok(None);
    }
    let Ok(capability) = serde_json::from_value::<ThMiniAppDebugCapabilities>(value) else {
        return Ok(None);
    };
    if !capability.is_well_formed() {
        return Ok(None);
    }
    Ok(Some(capability))
}

fn is_protocol_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit())
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopThMiniAppDebugCapabilities {
    pub protocol_version: String,
    #[serde(default)]
    pub supported: bool,
    #[serde(default)]
    pub webview: bool,
    #[serde(default)]
    pub devtools: bool,
    #[serde(default)]
    pub cdp_web_socket: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_tool: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugCdpCommand {
    #[serde(rename = "type")]
    pub kind: String,
    pub id: u64,
    pub method: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub params: Option<Value>,
    pub debug_session_ref: String,
    pub target_ref: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugCdpEvent {
    #[serde(rename = "type")]
    pub kind: String,
    pub sequence: u64,
    pub debug_session_ref: String,
    pub target_ref: String,
    pub method: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub params: Option<Value>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugCdpError {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<u64>,
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ThMiniAppDebugHostCallOutcome {
    Allowed,
    Denied,
    Failed,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugHostCallTrace {
    pub at: String,
    pub operation: String,
    pub capability: String,
    pub outcome: ThMiniAppDebugHostCallOutcome,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugStderrTrace {
    pub at: String,
    pub line: String,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppDebugBridgeTrace {
    pub host_calls: Vec<ThMiniAppDebugHostCallTrace>,
    pub stderr: Vec<ThMiniAppDebugStderrTrace>,
    pub host_calls_truncated: bool,
    pub stderr_truncated: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThMiniAppBridgeDebugInvokeResult {
    pub outcome: ThMiniAppBridgeInvokeResult,
    pub trace: ThMiniAppDebugBridgeTrace,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    tag = "phase",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum ThMiniAppDebugInvocationTrace {
    Start {
        request_id: String,
        method: String,
        at: String,
        input_bytes: u64,
    },
    End {
        request_id: String,
        method: String,
        at: String,
        duration_ms: u64,
        ok: bool,
        input_bytes: u64,
        result_bytes: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error_code: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error_stack: Option<String>,
        host_calls: Vec<ThMiniAppDebugHostCallTrace>,
        stderr: Vec<ThMiniAppDebugStderrTrace>,
        host_calls_truncated: bool,
        stderr_truncated: bool,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ThMiniAppDebugCapabilityReason {
    Missing,
    Malformed,
    ProtocolMismatch,
    Disabled,
    ProfileMissing,
    TransportMissing,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ThMiniAppDebugCapabilityStatus {
    pub supported: bool,
    pub reason: Option<ThMiniAppDebugCapabilityReason>,
}

pub fn query_th_mini_app_debug_capability(value: &Value) -> ThMiniAppDebugCapabilityStatus {
    if value.is_null() {
        return ThMiniAppDebugCapabilityStatus {
            supported: false,
            reason: Some(ThMiniAppDebugCapabilityReason::Missing),
        };
    }
    let Ok(capability) = serde_json::from_value::<ThMiniAppDebugCapabilities>(value.clone()) else {
        return ThMiniAppDebugCapabilityStatus {
            supported: false,
            reason: Some(ThMiniAppDebugCapabilityReason::Malformed),
        };
    };
    if !capability.is_well_formed() {
        return ThMiniAppDebugCapabilityStatus {
            supported: false,
            reason: Some(ThMiniAppDebugCapabilityReason::Malformed),
        };
    }
    if capability.protocol_version != TH_MINI_APP_DEBUG_PROTOCOL_VERSION {
        return ThMiniAppDebugCapabilityStatus {
            supported: false,
            reason: Some(ThMiniAppDebugCapabilityReason::ProtocolMismatch),
        };
    }
    if !capability.supported {
        return ThMiniAppDebugCapabilityStatus {
            supported: false,
            reason: Some(ThMiniAppDebugCapabilityReason::Disabled),
        };
    }
    if !capability
        .profiles
        .iter()
        .any(|profile| profile == TH_MINI_APP_DEBUG_PROFILE)
    {
        return ThMiniAppDebugCapabilityStatus {
            supported: false,
            reason: Some(ThMiniAppDebugCapabilityReason::ProfileMissing),
        };
    }
    if !capability
        .transports
        .iter()
        .any(|transport| transport == "cdp-websocket")
    {
        return ThMiniAppDebugCapabilityStatus {
            supported: false,
            reason: Some(ThMiniAppDebugCapabilityReason::TransportMissing),
        };
    }
    ThMiniAppDebugCapabilityStatus {
        supported: true,
        reason: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Value {
        serde_json::from_str(include_str!(
            "../../../../test/fixtures/th-mini-app-debug.json"
        ))
        .expect("the TH Mini App debug fixture is valid JSON")
    }

    #[test]
    fn shared_wire_fixtures_match_the_rust_protocol_models() {
        let fixture = fixture();
        assert_eq!(
            fixture["protocol"]["version"],
            TH_MINI_APP_DEBUG_PROTOCOL_VERSION
        );
        assert_eq!(fixture["protocol"]["profile"], TH_MINI_APP_DEBUG_PROFILE);
        assert_eq!(fixture["protocol"]["mcpTool"], TH_MINI_APP_DEBUG_MCP_TOOL);

        let valid = &fixture["valid"];
        let request_binding: ThMiniAppDebugRequestBinding =
            serde_json::from_value(valid["requestBinding"].clone())
                .expect("request binding fixture parses");
        let binding: ThMiniAppDebugSessionBinding =
            serde_json::from_value(valid["binding"].clone()).expect("binding fixture parses");
        let session: ThMiniAppDebugSession =
            serde_json::from_value(valid["session"].clone()).expect("session fixture parses");
        let request: ThMiniAppDebugRequest =
            serde_json::from_value(valid["request"].clone()).expect("request fixture parses");
        let ready: ThMiniAppDebugAccessResult =
            serde_json::from_value(valid["ready"].clone()).expect("ready fixture parses");
        let pending: ThMiniAppDebugAccessResult =
            serde_json::from_value(valid["pending"].clone()).expect("pending fixture parses");
        let claim: ThMiniAppDebugClaimResult =
            serde_json::from_value(valid["claimResult"].clone()).expect("claim fixture parses");
        let activate: ThMiniAppDebugSessionActivateInput =
            serde_json::from_value(valid["activateInput"].clone())
                .expect("activation fixture parses");
        let host: ThMiniAppDebugHostRegistration =
            serde_json::from_value(valid["hostRegistration"].clone())
                .expect("host registration fixture parses");
        let session_ready: ThMiniAppDebugSessionReady =
            serde_json::from_value(valid["sessionReady"].clone())
                .expect("session ready fixture parses");
        let host_client_messages: Vec<ThMiniAppDebugHostClientMessage> =
            serde_json::from_value(valid["hostClientMessages"].clone())
                .expect("host client messages parse");
        let host_server_messages: Vec<ThMiniAppDebugHostServerMessage> =
            serde_json::from_value(valid["hostServerMessages"].clone())
                .expect("host server messages parse");
        let command: ThMiniAppDebugCdpCommand = serde_json::from_value(valid["cdpCommand"].clone())
            .expect("CDP command fixture parses");
        let event: ThMiniAppDebugCdpEvent =
            serde_json::from_value(valid["cdpEvent"].clone()).expect("CDP event fixture parses");
        let cdp_error: ThMiniAppDebugCdpError =
            serde_json::from_value(valid["cdpError"].clone()).expect("CDP error fixture parses");
        let trace_start: ThMiniAppDebugInvocationTrace =
            serde_json::from_value(valid["traceStart"].clone())
                .expect("trace start fixture parses");
        let trace_end: ThMiniAppDebugInvocationTrace =
            serde_json::from_value(valid["traceEnd"].clone()).expect("trace end fixture parses");
        let bridge_debug: ThMiniAppBridgeDebugInvokeResult =
            serde_json::from_value(valid["bridgeDebugInvokeResult"].clone())
                .expect("Bridge debug invoke fixture parses");
        let capabilities: ThMiniAppDebugCapabilities =
            serde_json::from_value(valid["capabilities"].clone())
                .expect("capability fixture parses");
        let desktop: DesktopThMiniAppDebugCapabilities =
            serde_json::from_value(valid["desktopCapabilities"].clone())
                .expect("desktop capability fixture parses");

        assert_eq!(session.binding, binding);
        assert_eq!(request.binding, request_binding);
        assert_eq!(
            request.expected_control_plane_id.as_deref(),
            Some("cpl_expected")
        );
        assert_eq!(claim.binding, request_binding);
        assert_eq!(activate.request_ref, request.request_ref);
        assert_eq!(activate.debug_session_ref, session.debug_session_ref);
        assert_eq!(activate.opening_lease_id, binding.opening_lease_id);
        assert_eq!(host.host_token, session_ready.host.host_token);
        assert_eq!(session_ready.debug_session.binding, binding);
        assert_eq!(host_client_messages.len(), 6);
        assert_eq!(host_server_messages.len(), 5);
        assert_eq!(session.status, ThMiniAppDebugSessionStatus::Ready);
        assert_eq!(request.state, ThMiniAppDebugRequestState::Ready);
        assert!(matches!(ready, ThMiniAppDebugAccessResult::Ready(_)));
        assert!(matches!(pending, ThMiniAppDebugAccessResult::Pending(_)));
        assert_eq!(command.target_ref, event.target_ref);
        assert_eq!(cdp_error.code, "TH_MINI_APP_DEBUG_CDP_METHOD_DENIED");
        assert!(matches!(
            trace_start,
            ThMiniAppDebugInvocationTrace::Start { .. }
        ));
        assert!(matches!(
            trace_end,
            ThMiniAppDebugInvocationTrace::End { .. }
        ));
        assert!(bridge_debug.outcome.ok);
        assert_eq!(bridge_debug.trace.host_calls.len(), 1);
        assert_eq!(
            capabilities.protocol_version,
            TH_MINI_APP_DEBUG_PROTOCOL_VERSION
        );
        assert!(desktop.webview && desktop.devtools && desktop.cdp_web_socket);
    }

    #[test]
    fn shared_capabilities_and_binding_mismatches_fail_closed() {
        let fixture = fixture();
        let valid_binding: ThMiniAppDebugSessionBinding =
            serde_json::from_value(fixture["valid"]["binding"].clone())
                .expect("binding fixture parses");
        for case in fixture["bindingMismatches"]
            .as_array()
            .expect("binding mismatches are an array")
        {
            let mismatch: ThMiniAppDebugSessionBinding =
                serde_json::from_value(case["binding"].clone())
                    .expect("mismatched binding still parses");
            assert_ne!(mismatch, valid_binding, "{}", case["field"]);
        }

        for case in fixture["capabilityCases"]
            .as_array()
            .expect("capability cases are an array")
        {
            let status = query_th_mini_app_debug_capability(&case["value"]);
            assert_eq!(
                status.supported,
                case["supported"].as_bool().unwrap(),
                "{}",
                case["name"]
            );
            match case["reason"].as_str() {
                Some("missing") => {
                    assert_eq!(status.reason, Some(ThMiniAppDebugCapabilityReason::Missing))
                }
                Some("malformed") => {
                    assert_eq!(
                        status.reason,
                        Some(ThMiniAppDebugCapabilityReason::Malformed)
                    )
                }
                Some("protocol-mismatch") => assert_eq!(
                    status.reason,
                    Some(ThMiniAppDebugCapabilityReason::ProtocolMismatch)
                ),
                Some("disabled") => {
                    assert_eq!(
                        status.reason,
                        Some(ThMiniAppDebugCapabilityReason::Disabled)
                    )
                }
                Some("profile-missing") => assert_eq!(
                    status.reason,
                    Some(ThMiniAppDebugCapabilityReason::ProfileMissing)
                ),
                Some("transport-missing") => assert_eq!(
                    status.reason,
                    Some(ThMiniAppDebugCapabilityReason::TransportMissing)
                ),
                None => assert_eq!(status.reason, None),
                Some(reason) => panic!("unknown capability reason {reason}"),
            }
        }

        let expired = &fixture["expiredToken"];
        let ready: ThMiniAppDebugAccessResult =
            serde_json::from_value(expired["ready"].clone()).expect("expired token fixture parses");
        let ThMiniAppDebugAccessResult::Ready(ready) = ready else {
            panic!("expired token fixture must use the ready shape");
        };
        assert!(ready.expires_at.as_str() <= expired["now"].as_str().unwrap());
    }

    #[test]
    fn read_models_tolerate_additive_fields_while_inputs_stay_strict() {
        let fixture = fixture();
        let valid = &fixture["valid"];

        let mut request = valid["request"].clone();
        request["expectedControlPlaneId"] = serde_json::json!("cpl_expected");
        request["futureField"] = serde_json::json!(true);
        let request: ThMiniAppDebugRequest =
            serde_json::from_value(request).expect("request reads tolerate additive fields");
        assert_eq!(
            request.expected_control_plane_id.as_deref(),
            Some("cpl_expected")
        );

        let mut claim = valid["claimResult"].clone();
        claim["futureField"] = serde_json::json!(true);
        serde_json::from_value::<ThMiniAppDebugClaimResult>(claim)
            .expect("claim results tolerate additive fields");

        assert!(
            serde_json::from_value::<ThMiniAppDebugClaimInput>(serde_json::json!({
                "requestRef": "request_1",
                "hostRef": "host_1",
                "actorRef": "forged"
            }))
            .is_err()
        );
        let mut host_message = valid["hostClientMessages"][0].clone();
        host_message["actorRef"] = serde_json::json!("forged");
        assert!(serde_json::from_value::<ThMiniAppDebugHostClientMessage>(host_message).is_err());
    }
}

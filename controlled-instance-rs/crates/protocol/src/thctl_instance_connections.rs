use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

pub const THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION: &str = "2026-11-26";
pub const THCTL_INSTANCE_CONNECTIONS_PATH: &str = "/api/thctl-instance-connections";
pub const THCTL_INSTANCE_CONNECTIONS_DEFAULT_PATH: &str = "/api/thctl-instance-connections/default";
pub const THCTL_INSTANCE_CONNECTIONS_CONNECT_PATH: &str = "/api/thctl-instance-connections/connect";
/// Private Control Plane backend channel; never exposed through the generic instance proxy.
pub const THCTL_INSTANCE_CONNECTIONS_PRIVATE_CHANNEL_PATH: &str =
    "/api/internal/thctl-instance-connection";
/// Stays false until the instance state machine, managed app convergence,
/// Control Plane approval/execution, and UI paths are all implemented.
pub const THCTL_INSTANCE_CONNECTIONS_READY: bool = true;
pub const THCTL_INSTANCE_CONNECTIONS_WEBSOCKET_SUBPROTOCOL: &str =
    "task-handoff.thctl-instance.2026-11-26";
pub const THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER: &str = "x-task-handoff-control-plane-id";
pub const THCTL_INSTANCE_CONNECTIONS_USER_HEADER: &str = "x-task-handoff-user-id";

/// Additive capability for the multiplexed HTTP/WebSocket stream transport.
pub const THCTL_INSTANCE_STREAM_TRANSPORT_PROTOCOL_VERSION: &str = "2026-11-26";
pub const THCTL_INSTANCE_STREAM_TRANSPORT_MAX_FRAME_BYTES: usize = 128 * 1024;
pub const THCTL_INSTANCE_STREAM_TRANSPORT_MAX_STREAMS: usize = 64;

use crate::thctl_instance_control::ThctlInstanceStreamTransportCapabilities;

fn default_instance_scope() -> Vec<String> {
    vec!["instance".to_string()]
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct ThctlInstanceConnectionsCapabilities {
    pub supported: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub protocol_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contract_version: Option<String>,
    #[serde(default)]
    pub providers: Vec<String>,
    #[serde(default = "default_instance_scope")]
    pub authorization_scopes: Vec<String>,
    #[serde(default)]
    pub default_selection: bool,
    #[serde(default)]
    pub active_connect: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stream_transport: Option<ThctlInstanceStreamTransportCapabilities>,
}

/// Additive capabilities are normalized independently from their parent
/// document. A malformed value must close only this feature domain instead of
/// rejecting registration, heartbeats, or unrelated features.
pub fn deserialize_thctl_instance_connections<'de, D>(
    deserializer: D,
) -> Result<ThctlInstanceConnectionsCapabilities, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Value::deserialize(deserializer)?;
    Ok(
        serde_json::from_value::<ThctlInstanceConnectionsCapabilities>(value)
            .map(ThctlInstanceConnectionsCapabilities::sanitized)
            .unwrap_or_default(),
    )
}

impl Default for ThctlInstanceConnectionsCapabilities {
    fn default() -> Self {
        Self {
            supported: false,
            protocol_version: None,
            contract_version: None,
            providers: Vec::new(),
            authorization_scopes: Vec::new(),
            default_selection: false,
            active_connect: false,
            stream_transport: None,
        }
    }
}

impl ThctlInstanceConnectionsCapabilities {
    pub fn supported(contract_version: impl Into<String>) -> Self {
        Self {
            supported: true,
            protocol_version: Some(THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION.to_string()),
            contract_version: Some(contract_version.into()),
            providers: vec!["codex".to_string(), "opencode".to_string()],
            authorization_scopes: default_instance_scope(),
            default_selection: true,
            active_connect: true,
            stream_transport: Some(ThctlInstanceStreamTransportCapabilities::supported()),
        }
    }

    /// Unknown providers/scopes are additive and are ignored individually. A
    /// missing or future protocol version closes only this capability domain.
    pub fn sanitized(mut self) -> Self {
        if !self.supported
            || self.protocol_version.as_deref() != Some(THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION)
        {
            return Self::default();
        }
        let mut seen = HashSet::new();
        self.providers.retain(|provider| {
            matches!(provider.as_str(), "codex" | "opencode") && seen.insert(provider.clone())
        });
        self.authorization_scopes = default_instance_scope();
        self.stream_transport = self
            .stream_transport
            .map(ThctlInstanceStreamTransportCapabilities::normalized);
        self
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThctlInstanceConnectionRequestView {
    pub request_ref: String,
    pub revision: u64,
    /// Display origin only; never used for ownership, selection, or authorization.
    pub requester_session_id: String,
    pub scope: String,
    pub created_at: String,
    pub expires_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ThctlInstanceConnectionState {
    Connecting,
    Connected,
    Disconnected,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThctlInstanceConnectionChannelView {
    pub state: ThctlInstanceConnectionState,
    pub generation: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connected_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThctlInstanceAuthorizedControlPlane {
    pub control_plane_id: String,
    pub display_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    pub scope: String,
    pub authorization_revision: u64,
    pub granted_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
    pub connection: ThctlInstanceConnectionChannelView,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThctlInstanceConnectionDecision {
    pub decision: ThctlInstanceConnectionDecisionKind,
    pub expected_generation: String,
    pub expected_request_revision: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ThctlInstanceConnectionDecisionKind {
    Approve,
    Deny,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThctlInstanceConnectionDecisionResult {
    pub generation: String,
    pub request_ref: String,
    pub decision: ThctlInstanceConnectionDecisionKind,
    pub request_revision: u64,
    pub snapshot_revision: u64,
    pub decided_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThctlInstanceConnectionRevoke {
    pub expected_generation: String,
    pub expected_authorization_revision: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThctlInstanceConnectionRevokeResult {
    pub generation: String,
    pub control_plane_id: String,
    pub snapshot_revision: u64,
    pub revoked_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThctlInstanceConnectionDefault {
    pub expected_generation: String,
    pub expected_default_revision: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThctlInstanceConnectionDefaultResult {
    pub generation: String,
    pub control_plane_id: String,
    pub default_revision: u64,
    pub snapshot_revision: u64,
    pub set_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThctlInstanceConnectionConnectAuthorize {
    pub expected_generation: String,
    pub display_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThctlInstanceConnectionConnectResult {
    pub generation: String,
    pub control_plane_id: String,
    pub authorization_revision: u64,
    pub snapshot_revision: u64,
    pub authorized_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThctlInstanceConnectionSnapshot {
    pub protocol_version: String,
    pub instance_id: String,
    pub generation: String,
    pub revision: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_control_plane_id: Option<String>,
    #[serde(default)]
    pub default_control_plane_revision: u64,
    pub pending_requests: Vec<ThctlInstanceConnectionRequestView>,
    pub connections: Vec<ThctlInstanceAuthorizedControlPlane>,
}

impl ThctlInstanceConnectionSnapshot {
    pub fn sanitized(mut self) -> Option<Self> {
        if self.protocol_version != THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION {
            return None;
        }
        let mut seen = HashSet::new();
        self.connections.retain(|connection| {
            connection.scope == "instance"
                && !connection.control_plane_id.is_empty()
                && seen.insert(connection.control_plane_id.clone())
        });
        self.pending_requests.retain(|request| {
            request.scope == "instance"
                && !request.request_ref.is_empty()
                && !request.requester_session_id.is_empty()
        });
        self.pending_requests.sort_by(|left, right| {
            left.created_at
                .cmp(&right.created_at)
                .then_with(|| left.request_ref.cmp(&right.request_ref))
        });
        self.connections.sort_by(|left, right| {
            left.display_name
                .cmp(&right.display_name)
                .then_with(|| left.control_plane_id.cmp(&right.control_plane_id))
        });
        if self
            .default_control_plane_id
            .as_ref()
            .is_some_and(|default_id| {
                !self
                    .connections
                    .iter()
                    .any(|connection| &connection.control_plane_id == default_id)
            })
        {
            self.default_control_plane_id = None;
        }
        Some(self)
    }
}

pub const THCTL_INSTANCE_CONNECTIONS_CHANGED_EVENT_TYPE: &str =
    "thctl.instance-connections.changed";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThctlInstanceConnectionsChangedEvent {
    #[serde(rename = "type")]
    pub event_type: String,
    pub instance_id: String,
    pub generation: String,
    pub revision: u64,
}

impl ThctlInstanceConnectionsChangedEvent {
    pub fn new(
        instance_id: impl Into<String>,
        generation: impl Into<String>,
        revision: u64,
    ) -> Self {
        Self {
            event_type: THCTL_INSTANCE_CONNECTIONS_CHANGED_EVENT_TYPE.to_string(),
            instance_id: instance_id.into(),
            generation: generation.into(),
            revision,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn capability_defaults_and_future_versions_close_only_this_domain() {
        let missing: ThctlInstanceConnectionsCapabilities =
            serde_json::from_value(json!({})).expect("legacy");
        assert!(!missing.sanitized().supported);
        let unknown_provider: ThctlInstanceConnectionsCapabilities =
            serde_json::from_value(json!({
                "supported": true,
                "protocolVersion": THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
                "providers": ["future-provider", "codex"],
                "authorizationScopes": ["instance", "future-scope"]
            }))
            .expect("additive members");
        let unknown_provider = unknown_provider.sanitized();
        assert!(unknown_provider.supported);
        assert_eq!(unknown_provider.providers, vec!["codex"]);
        assert_eq!(unknown_provider.authorization_scopes, vec!["instance"]);
        let future: ThctlInstanceConnectionsCapabilities = serde_json::from_value(json!({
            "supported": true,
            "protocolVersion": "2026-11-25",
            "providers": ["codex"],
            "authorizationScopes": ["instance"]
        }))
        .expect("future");
        assert!(!future.sanitized().supported);
        let current = ThctlInstanceConnectionsCapabilities::supported("2").sanitized();
        assert!(current.supported);
        assert!(current.default_selection);
        assert!(current.active_connect);
        assert_eq!(current.providers, vec!["codex", "opencode"]);
    }

    #[test]
    fn active_connect_contract_is_additive_and_identity_is_server_derived() {
        assert_eq!(
            THCTL_INSTANCE_CONNECTIONS_CONNECT_PATH,
            "/api/thctl-instance-connections/connect"
        );
        let request: ThctlInstanceConnectionConnectAuthorize = serde_json::from_value(json!({
            "expectedGeneration": "generation_one",
            "displayName": "Alpha"
        }))
        .expect("connect request");
        assert_eq!(request.display_name, "Alpha");
        assert!(
            serde_json::from_value::<ThctlInstanceConnectionConnectAuthorize>(json!({
                "expectedGeneration": "generation_one",
                "displayName": "Alpha",
                "controlPlaneId": "must_not_be_client_selected"
            }))
            .is_err()
        );
    }

    #[test]
    fn malformed_additive_capability_does_not_reject_the_parent_document() {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Parent {
            #[serde(default, deserialize_with = "deserialize_thctl_instance_connections")]
            thctl_instance_connections: ThctlInstanceConnectionsCapabilities,
        }

        let parent: Parent = serde_json::from_value(json!({
            "thctlInstanceConnections": { "supported": "not-a-boolean" }
        }))
        .expect("additive capability must degrade in isolation");
        assert!(!parent.thctl_instance_connections.supported);
    }

    #[test]
    fn snapshot_sanitizes_duplicate_control_planes_and_unknown_fields() {
        let snapshot: ThctlInstanceConnectionSnapshot = serde_json::from_value(json!({
            "protocolVersion": THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
            "instanceId": "instance_one",
            "generation": "generation_one",
            "revision": 7,
            "defaultControlPlaneId": "cp_missing",
            "defaultControlPlaneRevision": 4,
            "pendingRequests": [],
            "connections": [
                {
                    "controlPlaneId": "cp_a",
                    "displayName": "Alpha",
                    "scope": "instance",
                    "authorizationRevision": 1,
                    "grantedAt": "2026-11-26T00:00:00.000Z",
                    "connection": { "state": "connected", "generation": 1 }
                },
                {
                    "controlPlaneId": "cp_a",
                    "displayName": "Duplicate",
                    "scope": "instance",
                    "authorizationRevision": 2,
                    "grantedAt": "2026-11-26T00:00:00.000Z",
                    "connection": { "state": "connecting", "generation": 0 }
                }
            ],
            "futureField": true
        }))
        .expect("snapshot");
        let snapshot = snapshot.sanitized().expect("current snapshot");
        assert_eq!(snapshot.connections.len(), 1);
        assert_eq!(snapshot.connections[0].display_name, "Alpha");
        assert_eq!(snapshot.default_control_plane_id, None);
        assert_eq!(snapshot.default_control_plane_revision, 4);
    }
}

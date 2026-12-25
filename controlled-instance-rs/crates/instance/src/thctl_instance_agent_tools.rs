use crate::thctl_instance_connections::{
    ThctlConnectionError, ThctlInstanceConnectionService, ThctlRequestOutcome,
    ThctlRequestOutcomeState,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{sync::Arc, time::Duration};
use tokio::sync::broadcast;

const DEFAULT_CONNECTION_WAIT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThctlInstanceConnectionToolInput {
    #[serde(default)]
    pub retry: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ConnectionToolConnection {
    control_plane_id: String,
    display_name: String,
    state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ConnectionToolPending {
    request_ref: String,
    created_at: String,
    expires_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ConnectionToolOutput {
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    request_ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    default_control_plane_id: Option<String>,
    connections: Vec<ConnectionToolConnection>,
    pending_requests: Vec<ConnectionToolPending>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

pub struct ThctlInstanceAgentTools {
    connections: Arc<ThctlInstanceConnectionService>,
    now: Arc<dyn Fn() -> i64 + Send + Sync>,
    connection_wait: Duration,
}

impl ThctlInstanceAgentTools {
    pub fn new(connections: Arc<ThctlInstanceConnectionService>) -> Self {
        Self {
            connections,
            now: Arc::new(|| chrono::Utc::now().timestamp_millis()),
            connection_wait: DEFAULT_CONNECTION_WAIT,
        }
    }

    pub fn with_clock(
        connections: Arc<ThctlInstanceConnectionService>,
        now: Arc<dyn Fn() -> i64 + Send + Sync>,
        connection_wait: Duration,
    ) -> Self {
        Self {
            connections,
            now,
            connection_wait,
        }
    }

    pub async fn connection(
        &self,
        requester_session_id: &str,
        input: ThctlInstanceConnectionToolInput,
    ) -> Value {
        let retry = input.retry.unwrap_or(false);
        if !self.connections.authorized_connections().is_empty() {
            return self.connection_output(requester_session_id, None);
        }

        let mut outcome = self
            .connections
            .latest_request_for_session(requester_session_id);
        if !retry
            && outcome
                .as_ref()
                .and_then(definitive_outcome_message)
                .is_some()
        {
            return self.connection_output(requester_session_id, outcome);
        }

        if !retry
            && outcome
                .as_ref()
                .is_some_and(|outcome| outcome.state == ThctlRequestOutcomeState::Pending)
        {
            let expires_at = outcome
                .as_ref()
                .map(|outcome| outcome.expires_at.clone())
                .unwrap_or_default();
            self.wait_for_authorization(requester_session_id, &expires_at)
                .await;
            return self.connection_output(requester_session_id, None);
        }

        let request = match self.connections.request_connection(requester_session_id) {
            Ok(request) => request,
            Err(error) => return connection_error_output(error),
        };
        self.wait_for_authorization(requester_session_id, &request.expires_at)
            .await;
        outcome = self.connections.request_outcome(&request.request_ref);
        self.connection_output(requester_session_id, outcome)
    }

    fn connection_output(
        &self,
        requester_session_id: &str,
        outcome: Option<ThctlRequestOutcome>,
    ) -> Value {
        let outcome = outcome.or_else(|| {
            self.connections
                .latest_request_for_session(requester_session_id)
        });
        let default_control_plane_id = self.connections.default_control_plane_id();
        let connections = self
            .connections
            .authorized_connections()
            .into_iter()
            .map(|connection| ConnectionToolConnection {
                control_plane_id: connection.control_plane_id,
                display_name: connection.display_name,
                state: match connection.state {
                    controlled_instance_protocol::ThctlInstanceConnectionState::Connecting => {
                        "connecting".to_string()
                    }
                    controlled_instance_protocol::ThctlInstanceConnectionState::Connected => {
                        "connected".to_string()
                    }
                    controlled_instance_protocol::ThctlInstanceConnectionState::Disconnected => {
                        "disconnected".to_string()
                    }
                },
                expires_at: connection.expires_at,
            })
            .collect::<Vec<_>>();
        if !connections.is_empty() {
            let connected = connections
                .iter()
                .filter(|connection| connection.state == "connected")
                .count();
            let default_connection_connected =
                default_control_plane_id.as_ref().is_some_and(|id| {
                    connections.iter().any(|connection| {
                        &connection.control_plane_id == id && connection.state == "connected"
                    })
                });
            let all_disconnected = connections
                .iter()
                .all(|connection| connection.state == "disconnected");
            return serde_json::to_value(ConnectionToolOutput {
                status: "granted",
                request_ref: outcome.as_ref().map(|outcome| outcome.request_ref.clone()),
                default_control_plane_id: default_control_plane_id.clone(),
                connections,
                pending_requests: Vec::new(),
                message: Some(if default_control_plane_id.is_some() {
                    if default_connection_connected {
                        "Run ordinary `thctl` commands in this AI Session shell; they use the default Control Plane automatically.".to_string()
                    } else {
                        "The default Control Plane is not connected. Reconnect it in the instance connection panel; ordinary `thctl` commands will not fall back to another Control Plane.".to_string()
                    }
                } else if connected == 1 {
                    "Run ordinary `thctl` commands in this AI Session shell.".to_string()
                } else if connected > 1 {
                    "Choose a default Control Plane in the instance connection panel, or set TASK_HANDOFF_THCTL_CONTROL_PLANE_ID for an explicit one-off override.".to_string()
                } else if all_disconnected {
                    "An instance connection is already authorized. Reconnect that Control Plane in the instance connection panel; a new approval is not required.".to_string()
                } else {
                    "The approved Control Plane connection is still being established.".to_string()
                }),
            })
            .unwrap_or(Value::Null);
        }

        if let Some(definitive) = outcome.as_ref().and_then(definitive_outcome_message) {
            return serde_json::to_value(definitive).unwrap_or(Value::Null);
        }

        let pending = outcome.as_ref().is_some_and(|outcome| {
            outcome.state == ThctlRequestOutcomeState::Pending
                && parse_timestamp(&outcome.expires_at) > (self.now)()
        });
        serde_json::to_value(ConnectionToolOutput {
            status: if pending { "pending" } else { "unavailable" },
            request_ref: outcome.as_ref().map(|outcome| outcome.request_ref.clone()),
            default_control_plane_id: None,
            connections: Vec::new(),
            pending_requests: if pending {
                outcome
                    .as_ref()
                    .map(|outcome| {
                        vec![ConnectionToolPending {
                            request_ref: outcome.request_ref.clone(),
                            created_at: outcome.created_at.clone(),
                            expires_at: outcome.expires_at.clone(),
                        }]
                    })
                    .unwrap_or_default()
            } else {
                Vec::new()
            },
            message: Some(if pending {
                "Approve this instance in a Control Plane approval center, then call thctl_instance_connection again."
                    .to_string()
            } else {
                "No Control Plane connection is available. Call thctl_instance_connection to request access."
                    .to_string()
            }),
        })
        .unwrap_or(Value::Null)
    }

    async fn wait_for_authorization(&self, requester_session_id: &str, expires_at: &str) {
        if self.connection_wait.is_zero() {
            return;
        }
        let now = (self.now)();
        let deadline =
            parse_timestamp(expires_at).min(now + self.connection_wait.as_millis() as i64);
        if deadline <= now {
            return;
        }
        let mut receiver = self.connections.subscribe();
        loop {
            if (self.now)() >= deadline {
                return;
            }
            if self
                .connections
                .authorized_connections()
                .iter()
                .any(|connection| {
                    connection.state
                        == controlled_instance_protocol::ThctlInstanceConnectionState::Connected
                })
            {
                return;
            }
            if self
                .connections
                .latest_request_for_session(requester_session_id)
                .as_ref()
                .and_then(definitive_outcome_message)
                .is_some()
            {
                return;
            }
            let remaining = deadline.saturating_sub((self.now)());
            if remaining <= 0 {
                return;
            }
            match tokio::time::timeout(Duration::from_millis(remaining as u64), receiver.recv())
                .await
            {
                Ok(Ok(_)) | Ok(Err(broadcast::error::RecvError::Lagged(_))) => {}
                Ok(Err(broadcast::error::RecvError::Closed)) | Err(_) => return,
            }
        }
    }
}

fn definitive_outcome_message(outcome: &ThctlRequestOutcome) -> Option<ConnectionToolOutput> {
    match outcome.state {
        ThctlRequestOutcomeState::Expired => Some(ConnectionToolOutput {
            status: "expired",
            request_ref: Some(outcome.request_ref.clone()),
            default_control_plane_id: None,
            connections: Vec::new(),
            pending_requests: Vec::new(),
            message: Some("The instance connection approval expired. Call thctl_instance_connection with retry=true when the user wants to request a new approval.".to_string()),
        }),
        ThctlRequestOutcomeState::Cancelled => Some(ConnectionToolOutput {
            status: "cancelled",
            request_ref: Some(outcome.request_ref.clone()),
            default_control_plane_id: None,
            connections: Vec::new(),
            pending_requests: Vec::new(),
            message: Some("The AI Session closed before the instance connection was approved. Call thctl_instance_connection with retry=true to request a new approval.".to_string()),
        }),
        ThctlRequestOutcomeState::Decided
            if !outcome.decisions.is_empty()
                && outcome
                    .decisions
                    .iter()
                    .all(|decision| decision.decision == controlled_instance_protocol::ThctlInstanceConnectionDecisionKind::Deny) =>
        {
            Some(ConnectionToolOutput {
                status: "denied",
                request_ref: Some(outcome.request_ref.clone()),
                default_control_plane_id: None,
                connections: Vec::new(),
                pending_requests: Vec::new(),
                message: Some("The available Control Plane denied this instance connection. Call thctl_instance_connection with retry=true only when the user wants to request a new approval.".to_string()),
            })
        }
        _ => None,
    }
}

fn connection_error_output(error: ThctlConnectionError) -> Value {
    serde_json::to_value(ConnectionToolOutput {
        status: "unavailable",
        request_ref: None,
        default_control_plane_id: None,
        connections: Vec::new(),
        pending_requests: Vec::new(),
        message: Some(error.message),
    })
    .unwrap_or(Value::Null)
}

fn parse_timestamp(value: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(value)
        .map(|timestamp| timestamp.timestamp_millis())
        .unwrap_or(i64::MIN)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::thctl_instance_connections::ThctlInstanceConnectionService;
    use controlled_instance_protocol::{
        ThctlInstanceConnectionDecision, ThctlInstanceConnectionDecisionKind,
    };
    use serde_json::json;
    use std::sync::{Arc, Mutex};
    use tokio::sync::mpsc;

    fn fixture() -> (Arc<ThctlInstanceConnectionService>, ThctlInstanceAgentTools) {
        let now = Arc::new(Mutex::new(1_800_000_000_000_i64));
        let clock = now.clone();
        let service = Arc::new(ThctlInstanceConnectionService::with_clock(
            "instance_one",
            "generation_one",
            crate::thctl_instance_connections::THCTL_INSTANCE_CONNECTION_REQUEST_TTL,
            Arc::new(move || {
                chrono::DateTime::from_timestamp_millis(*clock.lock().unwrap()).unwrap()
            }),
        ));
        let tools = ThctlInstanceAgentTools::with_clock(
            service.clone(),
            Arc::new(move || *now.lock().unwrap()),
            Duration::ZERO,
        );
        (service, tools)
    }

    fn approve(service: &ThctlInstanceConnectionService, request_ref: &str) {
        service
            .decide(
                "cp_a",
                "Alpha",
                request_ref,
                &ThctlInstanceConnectionDecision {
                    decision: ThctlInstanceConnectionDecisionKind::Approve,
                    expected_generation: service.generation().to_string(),
                    expected_request_revision: 0,
                },
            )
            .expect("approval");
    }

    #[tokio::test(start_paused = true)]
    async fn default_wait_returns_pending_after_one_minute_without_expiring_approval() {
        let (service, fixture_tools) = fixture();
        let tools = ThctlInstanceAgentTools {
            now: fixture_tools.now,
            ..ThctlInstanceAgentTools::new(service.clone())
        };
        let started = tokio::time::Instant::now();
        let result = tools
            .connection("session_one", ThctlInstanceConnectionToolInput::default())
            .await;
        assert_eq!(started.elapsed(), Duration::from_secs(60));
        assert_eq!(result["status"], json!("pending"));
        let snapshot = service.snapshot_for("cp_a").unwrap();
        assert_eq!(
            result["requestRef"],
            snapshot.pending_requests[0].request_ref
        );
    }

    #[tokio::test]
    async fn another_session_joins_the_same_pending_invitation() {
        let (service, tools) = fixture();
        let first = tools
            .connection("session_one", ThctlInstanceConnectionToolInput::default())
            .await;
        assert_eq!(first["status"], json!("pending"));
        let request_ref = first["requestRef"].as_str().unwrap().to_string();

        let second = tools
            .connection("session_two", ThctlInstanceConnectionToolInput::default())
            .await;
        assert_eq!(second["status"], json!("pending"));
        assert_eq!(second["requestRef"], json!(request_ref));
        assert_eq!(
            service.snapshot_for("cp_a").unwrap().pending_requests.len(),
            1
        );
        assert_eq!(
            service.snapshot_for("cp_a").unwrap().pending_requests[0].requester_session_id,
            "session_one"
        );

        approve(&service, &request_ref);
        let (sender, _receiver) = mpsc::channel(8);
        service
            .attach_channel("cp_a", "Alpha", None, sender)
            .expect("attach");
        let granted = tools
            .connection("session_two", ThctlInstanceConnectionToolInput::default())
            .await;
        assert_eq!(granted["status"], json!("granted"));
    }

    #[tokio::test]
    async fn disconnected_authorization_is_reused_without_a_new_request() {
        let (service, tools) = fixture();
        let request = service.request_connection("session_one").expect("request");
        approve(&service, &request.request_ref);
        let (sender, _receiver) = mpsc::channel(8);
        let attachment = service
            .attach_channel("cp_a", "Alpha", None, sender)
            .expect("attach");
        assert!(service.detach_channel("cp_a", attachment.channel_id));

        let output = tools
            .connection("session_two", ThctlInstanceConnectionToolInput::default())
            .await;
        assert_eq!(output["status"], json!("granted"));
        assert_eq!(output["connections"][0]["state"], json!("disconnected"));
        assert_eq!(output["pendingRequests"], json!([]));
        assert!(output["message"]
            .as_str()
            .unwrap()
            .contains("Reconnect that Control Plane"));
        assert_eq!(
            service.snapshot_for("cp_a").unwrap().pending_requests.len(),
            0
        );
    }
}

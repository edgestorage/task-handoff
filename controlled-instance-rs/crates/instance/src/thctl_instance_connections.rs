use crate::events::EventBus;
use chrono::{DateTime, Duration as ChronoDuration, SecondsFormat, Utc};
use controlled_instance_protocol::thctl_instance_control::ThctlInstanceChannelFrame;
use controlled_instance_protocol::{
    mint_entity_id, ThctlInstanceAuthorizedControlPlane, ThctlInstanceConnectionChannelView,
    ThctlInstanceConnectionConnectAuthorize, ThctlInstanceConnectionConnectResult,
    ThctlInstanceConnectionDecision, ThctlInstanceConnectionDecisionKind,
    ThctlInstanceConnectionDecisionResult, ThctlInstanceConnectionDefault,
    ThctlInstanceConnectionDefaultResult, ThctlInstanceConnectionRequestView,
    ThctlInstanceConnectionRevoke, ThctlInstanceConnectionRevokeResult,
    ThctlInstanceConnectionSnapshot, ThctlInstanceConnectionState,
    ThctlInstanceConnectionsChangedEvent, THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{Arc, Mutex, MutexGuard},
};
use tokio::sync::{broadcast, mpsc, watch};

pub const THCTL_INSTANCE_CONNECTION_REQUEST_TTL: ChronoDuration = ChronoDuration::minutes(5);
const CONTINUATION_AFTER_APPROVAL: ChronoDuration = ChronoDuration::minutes(1);
const MAX_CONNECTIONS: usize = 32;

#[derive(Debug, Clone)]
pub struct ThctlConnectionError {
    pub code: String,
    pub message: String,
    pub status_code: u16,
    pub details: serde_json::Value,
}

impl ThctlConnectionError {
    pub fn new(code: impl Into<String>, message: impl Into<String>, status_code: u16) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            status_code,
            details: serde_json::Value::Object(Default::default()),
        }
    }

    pub fn with_details(mut self, details: serde_json::Value) -> Self {
        self.details = details;
        self
    }
}

impl std::fmt::Display for ThctlConnectionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for ThctlConnectionError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThctlChannelClose {
    pub code: u16,
    pub reason: String,
}

#[derive(Debug, Clone)]
struct ChannelRecord {
    id: u64,
    close: watch::Sender<Option<ThctlChannelClose>>,
    sender: mpsc::Sender<ThctlInstanceChannelFrame>,
}

#[derive(Debug, Clone)]
struct AuthorizationRecord {
    control_plane_id: String,
    display_name: String,
    address: Option<String>,
    authorization_revision: u64,
    granted_at: String,
    expires_at: Option<String>,
    state: ThctlInstanceConnectionState,
    channel_generation: u64,
    connected_at: Option<String>,
    connection: Option<ChannelRecord>,
}

#[derive(Debug, Clone)]
struct DecisionRecord {
    decision: ThctlInstanceConnectionDecisionKind,
    authorization_revision: Option<u64>,
    decided_at: DateTime<Utc>,
}

pub(crate) struct ContinuationState {
    pub ready: bool,
    pub remaining_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RequestState {
    Pending,
    Resolved,
    Expired,
    Cancelled,
}

#[derive(Debug, Clone)]
struct RequestRecord {
    view: ThctlInstanceConnectionRequestView,
    state: RequestState,
    expires_at_ms: i64,
    decisions: BTreeMap<String, DecisionRecord>,
    waiters: BTreeSet<String>,
}

#[derive(Debug, Default)]
struct ConnectionState {
    revision: u64,
    default_control_plane_id: Option<String>,
    default_control_plane_revision: u64,
    next_channel_id: u64,
    requests: BTreeMap<String, RequestRecord>,
    authorizations: BTreeMap<String, AuthorizationRecord>,
    authorization_revisions: BTreeMap<String, u64>,
}

#[derive(Debug, Clone)]
pub struct ThctlAuthorizedConnection {
    pub control_plane_id: String,
    pub display_name: String,
    pub authorization_revision: u64,
    pub expires_at: Option<String>,
    pub state: ThctlInstanceConnectionState,
    pub channel_id: Option<u64>,
    pub sender: Option<mpsc::Sender<ThctlInstanceChannelFrame>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThctlRequestOutcomeState {
    Pending,
    Expired,
    Cancelled,
    Decided,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThctlRequestDecision {
    pub control_plane_id: String,
    pub decision: ThctlInstanceConnectionDecisionKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThctlRequestOutcome {
    pub request_ref: String,
    pub state: ThctlRequestOutcomeState,
    pub created_at: String,
    pub expires_at: String,
    pub decisions: Vec<ThctlRequestDecision>,
}

pub struct ThctlChannelAttachment {
    pub channel_id: u64,
    pub generation: String,
    pub revision: u64,
    pub close: watch::Receiver<Option<ThctlChannelClose>>,
}

pub struct ThctlInstanceConnectionService {
    instance_id: String,
    generation: String,
    request_ttl: ChronoDuration,
    now: Arc<dyn Fn() -> DateTime<Utc> + Send + Sync>,
    state: Mutex<ConnectionState>,
    changed: broadcast::Sender<ThctlInstanceConnectionsChangedEvent>,
    events: Option<EventBus>,
}

impl ThctlInstanceConnectionService {
    pub fn new(instance_id: impl Into<String>) -> Self {
        Self::with_clock(
            instance_id,
            mint_entity_id("thcig"),
            THCTL_INSTANCE_CONNECTION_REQUEST_TTL,
            Arc::new(Utc::now),
        )
    }

    pub fn with_generation(instance_id: impl Into<String>, generation: impl Into<String>) -> Self {
        Self::with_clock(
            instance_id,
            generation,
            THCTL_INSTANCE_CONNECTION_REQUEST_TTL,
            Arc::new(Utc::now),
        )
    }

    pub fn with_clock(
        instance_id: impl Into<String>,
        generation: impl Into<String>,
        request_ttl: ChronoDuration,
        now: Arc<dyn Fn() -> DateTime<Utc> + Send + Sync>,
    ) -> Self {
        let (changed, _) = broadcast::channel(256);
        Self {
            instance_id: required_identity(&instance_id.into(), "instance id")
                .unwrap_or_else(|error| panic!("{error}")),
            generation: required_identity(&generation.into(), "instance generation")
                .unwrap_or_else(|error| panic!("{error}")),
            request_ttl,
            now,
            state: Mutex::new(ConnectionState::default()),
            changed,
            events: None,
        }
    }

    pub(crate) fn with_events(mut self, events: EventBus) -> Self {
        self.events = Some(events);
        self
    }

    pub fn instance_id(&self) -> &str {
        &self.instance_id
    }

    pub fn generation(&self) -> &str {
        &self.generation
    }

    pub fn subscribe(&self) -> broadcast::Receiver<ThctlInstanceConnectionsChangedEvent> {
        self.changed.subscribe()
    }

    pub fn revision(&self) -> u64 {
        let mut state = self.lock();
        self.expire_locked(&mut state);
        state.revision
    }

    pub fn default_control_plane_id(&self) -> Option<String> {
        let mut state = self.lock();
        self.expire_locked(&mut state);
        state
            .default_control_plane_id
            .clone()
            .filter(|control_plane_id| state.authorizations.contains_key(control_plane_id))
    }

    pub fn authorized_connections(&self) -> Vec<ThctlAuthorizedConnection> {
        let mut state = self.lock();
        self.expire_locked(&mut state);
        state
            .authorizations
            .values()
            .map(|record| ThctlAuthorizedConnection {
                control_plane_id: record.control_plane_id.clone(),
                display_name: record.display_name.clone(),
                authorization_revision: record.authorization_revision,
                expires_at: record.expires_at.clone(),
                state: record.state.clone(),
                channel_id: record.connection.as_ref().map(|channel| channel.id),
                sender: record
                    .connection
                    .as_ref()
                    .map(|channel| channel.sender.clone()),
            })
            .collect()
    }

    /// The pending invitation is instance-wide and disappears for every
    /// Control Plane as soon as any one of them decides, matching CDP instance
    /// access approval. A caller that already holds an authorization does not
    /// need the invitation either. Every authenticated caller sees the same
    /// instance-wide connection list.
    pub fn snapshot_for(
        &self,
        control_plane_id: &str,
    ) -> Result<ThctlInstanceConnectionSnapshot, ThctlConnectionError> {
        let caller = required_identity(control_plane_id, "Control Plane id")?;
        let mut state = self.lock();
        self.expire_locked(&mut state);
        let mut pending_requests = state
            .requests
            .values()
            .filter(|record| record.state == RequestState::Pending)
            .filter(|_| !state.authorizations.contains_key(&caller))
            .map(|record| record.view.clone())
            .collect::<Vec<_>>();
        pending_requests.sort_by(|left, right| {
            left.created_at
                .cmp(&right.created_at)
                .then_with(|| left.request_ref.cmp(&right.request_ref))
        });
        let mut connections = state
            .authorizations
            .values()
            .map(|record| ThctlInstanceAuthorizedControlPlane {
                control_plane_id: record.control_plane_id.clone(),
                display_name: record.display_name.clone(),
                address: record.address.clone(),
                scope: "instance".to_string(),
                authorization_revision: record.authorization_revision,
                granted_at: record.granted_at.clone(),
                expires_at: record.expires_at.clone(),
                connection: ThctlInstanceConnectionChannelView {
                    state: record.state.clone(),
                    generation: record.channel_generation,
                    connected_at: record.connected_at.clone(),
                },
            })
            .collect::<Vec<_>>();
        connections.sort_by(|left, right| {
            left.display_name
                .cmp(&right.display_name)
                .then_with(|| left.control_plane_id.cmp(&right.control_plane_id))
        });
        ThctlInstanceConnectionSnapshot {
            protocol_version: THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION.to_string(),
            instance_id: self.instance_id.clone(),
            generation: self.generation.clone(),
            revision: state.revision,
            default_control_plane_id: state.default_control_plane_id.clone(),
            default_control_plane_revision: state.default_control_plane_revision,
            pending_requests,
            connections,
        }
        .sanitized()
        .ok_or_else(|| {
            ThctlConnectionError::new(
                "THCTL_CONNECTION_STATE_INVALID",
                "The instance connection snapshot could not be normalized.",
                500,
            )
        })
    }

    pub fn request_connection(
        &self,
        requester_session_id: &str,
    ) -> Result<ThctlInstanceConnectionRequestView, ThctlConnectionError> {
        let session_id = required_identity(requester_session_id, "AI Session id")?;
        let now = (self.now)();
        let mut state = self.lock();
        self.expire_locked(&mut state);
        if let Some(record) = state
            .requests
            .values_mut()
            .find(|record| record.state == RequestState::Pending)
        {
            record.waiters.insert(session_id);
            return Ok(record.view.clone());
        }
        let expires_at = now + self.request_ttl;
        let view = ThctlInstanceConnectionRequestView {
            request_ref: mint_entity_id("thcreq"),
            revision: 0,
            requester_session_id: session_id.clone(),
            scope: "instance".to_string(),
            created_at: rfc3339(now),
            expires_at: rfc3339(expires_at),
        };
        state.requests.insert(
            view.request_ref.clone(),
            RequestRecord {
                view: view.clone(),
                state: RequestState::Pending,
                expires_at_ms: expires_at.timestamp_millis(),
                decisions: BTreeMap::new(),
                waiters: BTreeSet::from([session_id]),
            },
        );
        self.bump_revision_locked(&mut state);
        if let Some(events) = &self.events {
            events.publish("instance.thctl.prepare", serde_json::json!({}));
        }
        Ok(view)
    }

    pub fn request_outcome(&self, request_ref: &str) -> Option<ThctlRequestOutcome> {
        let mut state = self.lock();
        self.expire_locked(&mut state);
        state.requests.get(request_ref).map(outcome_for)
    }

    pub(crate) fn continuation_state(
        &self,
        request_ref: &str,
        session_id: &str,
    ) -> Option<ContinuationState> {
        let mut state = self.lock();
        self.expire_locked(&mut state);
        let record = state.requests.get(request_ref)?;
        if !record.waiters.contains(session_id) {
            return None;
        }
        let now = (self.now)().timestamp_millis();
        if record.state == RequestState::Pending {
            return Some(ContinuationState {
                ready: false,
                remaining_ms: record.expires_at_ms - now,
            });
        }
        let (caller, approval) = record.decisions.iter().next()?;
        let remaining_ms =
            (approval.decided_at + CONTINUATION_AFTER_APPROVAL).timestamp_millis() - now;
        if remaining_ms <= 0 {
            return None;
        }
        let authorization = state.authorizations.get(caller)?;
        if approval.authorization_revision? != authorization.authorization_revision {
            return None;
        }
        let available = |entry: &AuthorizationRecord| {
            entry.state == ThctlInstanceConnectionState::Connected
                && entry
                    .connection
                    .as_ref()
                    .is_some_and(|channel| !channel.sender.is_closed())
        };
        let selected = match &state.default_control_plane_id {
            Some(default) => default == caller,
            None => {
                state
                    .authorizations
                    .values()
                    .filter(|entry| available(entry))
                    .count()
                    == 1
            }
        };
        Some(ContinuationState {
            ready: selected && available(authorization),
            remaining_ms,
        })
    }

    pub fn latest_request_for_session(
        &self,
        requester_session_id: &str,
    ) -> Option<ThctlRequestOutcome> {
        let session_id = requester_session_id.trim();
        if session_id.is_empty() {
            return None;
        }
        let mut state = self.lock();
        self.expire_locked(&mut state);
        state
            .requests
            .values()
            .filter(|record| record.waiters.contains(session_id))
            .max_by(|left, right| {
                left.view
                    .created_at
                    .cmp(&right.view.created_at)
                    .then_with(|| left.view.request_ref.cmp(&right.view.request_ref))
            })
            .map(outcome_for)
    }

    pub fn decide(
        &self,
        control_plane_id: &str,
        display_name: &str,
        request_ref: &str,
        decision: &ThctlInstanceConnectionDecision,
    ) -> Result<ThctlInstanceConnectionDecisionResult, ThctlConnectionError> {
        let caller = required_identity(control_plane_id, "Control Plane id")?;
        let name = required_identity(display_name, "Control Plane display name")?;
        if decision.expected_generation != self.generation {
            return Err(self.generation_error());
        }
        let now = (self.now)();
        let mut state = self.lock();
        self.expire_locked(&mut state);
        let current_request_revision = {
            let record = state.requests.get(request_ref).ok_or_else(|| {
                ThctlConnectionError::new(
                    "THCTL_CONNECTION_REQUEST_STALE",
                    "The instance connection request is no longer pending.",
                    409,
                )
                .with_details(serde_json::json!({"requestRef": request_ref}))
            })?;
            if let Some(previous) = record.decisions.get(&caller) {
                return Err(ThctlConnectionError::new(
                    "THCTL_CONNECTION_ALREADY_DECIDED",
                    "This Control Plane already decided the instance connection request.",
                    409,
                )
                .with_details(serde_json::json!({
                    "requestRef": request_ref,
                    "decision": decision_kind_name(previous.decision.clone())
                })));
            }
            if record.state != RequestState::Pending {
                return Err(ThctlConnectionError::new(
                    "THCTL_CONNECTION_REQUEST_STALE",
                    "The instance connection request is no longer pending.",
                    409,
                )
                .with_details(serde_json::json!({"requestRef": request_ref})));
            }
            if decision.expected_request_revision != record.view.revision {
                return Err(ThctlConnectionError::new(
                    "THCTL_CONNECTION_REQUEST_STALE",
                    "The instance connection request changed before it was decided.",
                    409,
                )
                .with_details(serde_json::json!({
                    "requestRef": request_ref,
                    "actualRevision": record.view.revision
                })));
            }
            record.view.revision
        };
        let authorization_revision =
            if decision.decision == ThctlInstanceConnectionDecisionKind::Approve {
                Some(
                    self.grant_authorization(&mut state, &caller, &name, None, now)?
                        .0,
                )
            } else {
                None
            };
        let request_revision = current_request_revision.saturating_add(1);
        let record = state
            .requests
            .get_mut(request_ref)
            .expect("the request was checked above");
        record.state = RequestState::Resolved;
        record.view.revision = request_revision;
        record.decisions.insert(
            caller.clone(),
            DecisionRecord {
                decision: decision.decision.clone(),
                authorization_revision,
                decided_at: now,
            },
        );
        let snapshot_revision = self.bump_revision_locked(&mut state);
        Ok(ThctlInstanceConnectionDecisionResult {
            generation: self.generation.clone(),
            request_ref: request_ref.to_string(),
            decision: decision.decision.clone(),
            request_revision,
            snapshot_revision,
            decided_at: rfc3339(now),
        })
    }

    pub fn revoke(
        &self,
        control_plane_id: &str,
        revoked: &ThctlInstanceConnectionRevoke,
    ) -> Result<ThctlInstanceConnectionRevokeResult, ThctlConnectionError> {
        let caller = required_identity(control_plane_id, "Control Plane id")?;
        if revoked.expected_generation != self.generation {
            return Err(self.generation_error());
        }
        let now = (self.now)();
        let mut state = self.lock();
        self.expire_locked(&mut state);
        let Some(authorization) = state.authorizations.get(&caller) else {
            return Err(self.authorization_stale_error(&caller, None));
        };
        if authorization.authorization_revision != revoked.expected_authorization_revision {
            return Err(
                self.authorization_stale_error(&caller, Some(authorization.authorization_revision))
            );
        }
        let authorization = state
            .authorizations
            .remove(&caller)
            .expect("the authorization was checked above");
        close_channel(
            &authorization,
            4002,
            "Control Plane revoked its instance connection authorization.",
        );
        if state.default_control_plane_id.as_deref() == Some(caller.as_str()) {
            state.default_control_plane_id = None;
            state.default_control_plane_revision =
                state.default_control_plane_revision.saturating_add(1);
        }
        let snapshot_revision = self.bump_revision_locked(&mut state);
        Ok(ThctlInstanceConnectionRevokeResult {
            generation: self.generation.clone(),
            control_plane_id: caller,
            snapshot_revision,
            revoked_at: rfc3339(now),
        })
    }

    /// Selects the Control Plane ordinary thctl commands use when no explicit
    /// target is supplied. The default is runtime state and is cleared when the
    /// selected authorization is revoked.
    pub fn set_default_control_plane(
        &self,
        control_plane_id: &str,
        selection: &ThctlInstanceConnectionDefault,
    ) -> Result<ThctlInstanceConnectionDefaultResult, ThctlConnectionError> {
        let caller = required_identity(control_plane_id, "Control Plane id")?;
        if selection.expected_generation != self.generation {
            return Err(self.generation_error());
        }
        let now = (self.now)();
        let mut state = self.lock();
        self.expire_locked(&mut state);
        if !state.authorizations.contains_key(&caller) {
            return Err(ThctlConnectionError::new(
                "THCTL_CONNECTION_AUTHORIZATION_REQUIRED",
                "The Control Plane is not authorized to connect to this instance.",
                403,
            )
            .with_details(serde_json::json!({"controlPlaneId": caller})));
        }
        if selection.expected_default_revision != state.default_control_plane_revision {
            return Err(ThctlConnectionError::new(
                "THCTL_CONNECTION_DEFAULT_STALE",
                "The default instance connection changed before it was updated.",
                409,
            )
            .with_details(serde_json::json!({
                "controlPlaneId": caller,
                "actualDefaultRevision": state.default_control_plane_revision,
            })));
        }
        if state.default_control_plane_id.as_deref() != Some(caller.as_str()) {
            state.default_control_plane_id = Some(caller.clone());
            state.default_control_plane_revision =
                state.default_control_plane_revision.saturating_add(1);
            self.bump_revision_locked(&mut state);
        }
        Ok(ThctlInstanceConnectionDefaultResult {
            generation: self.generation.clone(),
            control_plane_id: caller,
            default_revision: state.default_control_plane_revision,
            snapshot_revision: state.revision,
            set_at: rfc3339(now),
        })
    }

    /// Authorizes this Control Plane without requiring an AI Session request.
    /// Repeating the action reuses the durable authorization and only repairs
    /// the backend channel.
    pub fn connect(
        &self,
        control_plane_id: &str,
        display_name: &str,
        request: &ThctlInstanceConnectionConnectAuthorize,
    ) -> Result<ThctlInstanceConnectionConnectResult, ThctlConnectionError> {
        let caller = required_identity(control_plane_id, "Control Plane id")?;
        let name = required_identity(display_name, "Control Plane display name")?;
        let address = optional_address(request.address.as_deref())?;
        if request.expected_generation != self.generation {
            return Err(self.generation_error());
        }
        let now = (self.now)();
        let mut state = self.lock();
        self.expire_locked(&mut state);
        let (authorization_revision, authorized_at) =
            self.grant_authorization(&mut state, &caller, &name, address.as_deref(), now)?;
        for record in state.requests.values_mut() {
            if record.state != RequestState::Pending {
                continue;
            }
            record.state = RequestState::Resolved;
            record.view.revision = record.view.revision.saturating_add(1);
            record.decisions.insert(
                caller.clone(),
                DecisionRecord {
                    decision: ThctlInstanceConnectionDecisionKind::Approve,
                    authorization_revision: Some(authorization_revision),
                    decided_at: now,
                },
            );
        }
        let snapshot_revision = self.bump_revision_locked(&mut state);
        Ok(ThctlInstanceConnectionConnectResult {
            generation: self.generation.clone(),
            control_plane_id: caller,
            authorization_revision,
            snapshot_revision,
            authorized_at,
        })
    }

    pub fn attach_channel(
        &self,
        control_plane_id: &str,
        display_name: &str,
        address: Option<&str>,
        sender: mpsc::Sender<ThctlInstanceChannelFrame>,
    ) -> Result<ThctlChannelAttachment, ThctlConnectionError> {
        let caller = required_identity(control_plane_id, "Control Plane id")?;
        let name = required_identity(display_name, "Control Plane display name")?;
        let address = optional_address(address)?;
        let now = (self.now)();
        let mut state = self.lock();
        self.expire_locked(&mut state);
        if !state.authorizations.contains_key(&caller) {
            return Err(ThctlConnectionError::new(
                "THCTL_CONNECTION_AUTHORIZATION_REQUIRED",
                "The Control Plane is not authorized to connect to this instance.",
                403,
            )
            .with_details(serde_json::json!({"controlPlaneId": caller})));
        }
        state.next_channel_id = state.next_channel_id.saturating_add(1);
        let channel_id = state.next_channel_id;
        let (close, close_rx) = watch::channel(None);
        let authorization = state.authorizations.get_mut(&caller).ok_or_else(|| {
            ThctlConnectionError::new(
                "THCTL_CONNECTION_AUTHORIZATION_REQUIRED",
                "The Control Plane is not authorized to connect to this instance.",
                403,
            )
            .with_details(serde_json::json!({"controlPlaneId": caller}))
        })?;
        let channel_generation = authorization.channel_generation.saturating_add(1);
        if let Some(previous) = authorization.connection.take() {
            let _ = previous.close.send(Some(ThctlChannelClose {
                code: 4001,
                reason: "A newer instance connection channel replaced this one.".to_string(),
            }));
        }
        authorization.display_name = name;
        if address.is_some() {
            authorization.address = address;
        }
        authorization.state = ThctlInstanceConnectionState::Connected;
        authorization.channel_generation = channel_generation;
        authorization.connected_at = Some(rfc3339(now));
        authorization.connection = Some(ChannelRecord {
            id: channel_id,
            close,
            sender,
        });
        let revision = self.bump_revision_locked(&mut state);
        Ok(ThctlChannelAttachment {
            channel_id,
            generation: self.generation.clone(),
            revision,
            close: close_rx,
        })
    }

    pub fn detach_channel(&self, control_plane_id: &str, channel_id: u64) -> bool {
        let caller = control_plane_id.trim();
        let mut state = self.lock();
        let Some(authorization) = state.authorizations.get_mut(caller) else {
            return false;
        };
        if authorization
            .connection
            .as_ref()
            .is_none_or(|channel| channel.id != channel_id)
        {
            return false;
        }
        authorization.connection = None;
        authorization.state = ThctlInstanceConnectionState::Disconnected;
        authorization.connected_at = None;
        self.bump_revision_locked(&mut state);
        true
    }

    pub fn cleanup_session(&self, requester_session_id: &str) -> usize {
        let session_id = requester_session_id.trim();
        if session_id.is_empty() {
            return 0;
        }
        let mut state = self.lock();
        self.expire_locked(&mut state);
        let mut affected = 0;
        for record in state.requests.values_mut() {
            if !record.waiters.remove(session_id) {
                continue;
            }
            if record.state == RequestState::Pending && record.waiters.is_empty() {
                record.state = RequestState::Cancelled;
                record.view.revision = record.view.revision.saturating_add(1);
                affected += 1;
            }
        }
        if affected > 0 {
            self.bump_revision_locked(&mut state);
        }
        affected
    }

    pub fn close(&self) {
        let mut state = self.lock();
        for authorization in state.authorizations.values_mut() {
            close_channel(
                authorization,
                1001,
                "The controlled instance is shutting down.",
            );
            authorization.connection = None;
            authorization.state = ThctlInstanceConnectionState::Disconnected;
            authorization.connected_at = None;
        }
    }

    pub fn channel_close_receiver(
        &self,
        control_plane_id: &str,
    ) -> Option<watch::Receiver<Option<ThctlChannelClose>>> {
        let state = self.lock();
        state
            .authorizations
            .get(control_plane_id.trim())
            .and_then(|authorization| authorization.connection.as_ref())
            .map(|channel| channel.close.subscribe())
    }

    fn expire_locked(&self, state: &mut ConnectionState) {
        let now = (self.now)();
        let now_ms = now.timestamp_millis();
        let mut changed = false;
        for record in state.requests.values_mut() {
            if record.state != RequestState::Pending || record.expires_at_ms > now_ms {
                continue;
            }
            record.state = RequestState::Expired;
            record.view.revision = record.view.revision.saturating_add(1);
            changed = true;
        }
        if changed {
            self.bump_revision_locked(state);
        }
    }

    fn bump_revision_locked(&self, state: &mut ConnectionState) -> u64 {
        state.revision = state.revision.saturating_add(1);
        let event = self.change_notice(state.revision);
        if let Some(events) = &self.events {
            if let Ok(payload) = serde_json::to_value(&event) {
                events.publish(&event.event_type, payload);
            }
        }
        let _ = self.changed.send(event);
        state.revision
    }

    fn change_notice(&self, revision: u64) -> ThctlInstanceConnectionsChangedEvent {
        ThctlInstanceConnectionsChangedEvent::new(&self.instance_id, &self.generation, revision)
    }

    fn lock(&self) -> MutexGuard<'_, ConnectionState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn generation_error(&self) -> ThctlConnectionError {
        ThctlConnectionError::new(
            "THCTL_CONNECTION_GENERATION_STALE",
            "The controlled instance restarted; recover the authoritative snapshot.",
            409,
        )
        .with_details(serde_json::json!({"actualGeneration": self.generation}))
    }

    fn authorization_stale_error(
        &self,
        control_plane_id: &str,
        actual_revision: Option<u64>,
    ) -> ThctlConnectionError {
        let mut details = serde_json::json!({"controlPlaneId": control_plane_id});
        if let Some(revision) = actual_revision {
            details["actualAuthorizationRevision"] = serde_json::json!(revision);
        }
        ThctlConnectionError::new(
            "THCTL_CONNECTION_AUTHORIZATION_STALE",
            "The instance connection authorization is no longer current.",
            409,
        )
        .with_details(details)
    }

    fn grant_authorization(
        &self,
        state: &mut ConnectionState,
        caller: &str,
        name: &str,
        address: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<(u64, String), ThctlConnectionError> {
        if let Some(authorization) = state.authorizations.get_mut(caller) {
            authorization.display_name = name.to_string();
            if address.is_some() {
                authorization.address = address.map(str::to_string);
            }
            authorization.expires_at = None;
            if authorization.state != ThctlInstanceConnectionState::Connected {
                authorization.state = ThctlInstanceConnectionState::Connecting;
            }
            return Ok((
                authorization.authorization_revision,
                authorization.granted_at.clone(),
            ));
        }
        if state.authorizations.len() >= MAX_CONNECTIONS {
            return Err(ThctlConnectionError::new(
                "THCTL_CONNECTION_LIMIT",
                "Too many Control Planes are authorized for this instance.",
                429,
            ));
        }
        let next_revision = state
            .authorization_revisions
            .get(caller)
            .copied()
            .unwrap_or_default()
            .saturating_add(1);
        state
            .authorization_revisions
            .insert(caller.to_string(), next_revision);
        let granted_at = rfc3339(now);
        state.authorizations.insert(
            caller.to_string(),
            AuthorizationRecord {
                control_plane_id: caller.to_string(),
                display_name: name.to_string(),
                address: address.map(str::to_string),
                authorization_revision: next_revision,
                granted_at: granted_at.clone(),
                expires_at: None,
                state: ThctlInstanceConnectionState::Connecting,
                channel_generation: 0,
                connected_at: None,
                connection: None,
            },
        );
        Ok((next_revision, granted_at))
    }
}

fn required_identity(value: &str, field: &str) -> Result<String, ThctlConnectionError> {
    let normalized = value.trim();
    if normalized.is_empty() || normalized.chars().count() > 160 {
        return Err(ThctlConnectionError::new(
            "THCTL_CONNECTION_IDENTITY_REQUIRED",
            format!("A verified {field} is required."),
            403,
        ));
    }
    Ok(normalized.to_string())
}

fn optional_address(value: Option<&str>) -> Result<Option<String>, ThctlConnectionError> {
    let Some(value) = value else {
        return Ok(None);
    };
    let normalized = value.trim();
    if normalized.is_empty() {
        return Ok(None);
    }
    Ok(Some(normalized.chars().take(255).collect()))
}

fn rfc3339(value: DateTime<Utc>) -> String {
    value.to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn decision_kind_name(decision: ThctlInstanceConnectionDecisionKind) -> &'static str {
    match decision {
        ThctlInstanceConnectionDecisionKind::Approve => "approve",
        ThctlInstanceConnectionDecisionKind::Deny => "deny",
    }
}

fn outcome_for(record: &RequestRecord) -> ThctlRequestOutcome {
    let state = match record.state {
        RequestState::Expired => ThctlRequestOutcomeState::Expired,
        RequestState::Cancelled => ThctlRequestOutcomeState::Cancelled,
        RequestState::Resolved => ThctlRequestOutcomeState::Decided,
        RequestState::Pending if !record.decisions.is_empty() => ThctlRequestOutcomeState::Decided,
        RequestState::Pending => ThctlRequestOutcomeState::Pending,
    };
    ThctlRequestOutcome {
        request_ref: record.view.request_ref.clone(),
        state,
        created_at: record.view.created_at.clone(),
        expires_at: record.view.expires_at.clone(),
        decisions: record
            .decisions
            .iter()
            .map(|(control_plane_id, decision)| ThctlRequestDecision {
                control_plane_id: control_plane_id.clone(),
                decision: decision.decision.clone(),
            })
            .collect(),
    }
}

fn close_channel(authorization: &AuthorizationRecord, code: u16, reason: &str) {
    if let Some(channel) = authorization.connection.as_ref() {
        let _ = channel.close.send(Some(ThctlChannelClose {
            code,
            reason: reason.to_string(),
        }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use controlled_instance_protocol::{
        ThctlInstanceConnectionDecision, ThctlInstanceConnectionRevoke,
    };

    fn fixture() -> (ThctlInstanceConnectionService, Arc<Mutex<DateTime<Utc>>>) {
        let now = Arc::new(Mutex::new(
            DateTime::parse_from_rfc3339("2026-11-26T00:00:00Z")
                .expect("timestamp")
                .with_timezone(&Utc),
        ));
        let clock = now.clone();
        (
            ThctlInstanceConnectionService::with_clock(
                "instance_one",
                "generation_one",
                THCTL_INSTANCE_CONNECTION_REQUEST_TTL,
                Arc::new(move || *now.lock().unwrap()),
            ),
            clock,
        )
    }

    #[test]
    fn thctl_instance_connection_notice_uses_the_shared_event_bus() {
        let (service, _) = fixture();
        let events = EventBus::default();
        let mut receiver = events.subscribe();
        let service = service.with_events(events);
        service.request_connection("session_one").expect("request");
        let event = receiver.try_recv().expect("shared event");
        assert_eq!(event.topic, "instances");
        assert_eq!(event.payload["type"], "thctl.instance-connections.changed");
        assert_eq!(event.payload["revision"], 1);
        let prepare = receiver.try_recv().expect("prepare managed CLI");
        assert_eq!(prepare.r#type, "instance.thctl.prepare");
        service.request_connection("session_two").expect("join");
        assert!(receiver.try_recv().is_err());
    }

    fn approve(
        service: &ThctlInstanceConnectionService,
        control_plane: &str,
        name: &str,
        request_ref: &str,
        expected_request_revision: u64,
    ) {
        service
            .decide(
                control_plane,
                name,
                request_ref,
                &ThctlInstanceConnectionDecision {
                    decision: ThctlInstanceConnectionDecisionKind::Approve,
                    expected_generation: service.generation().to_string(),
                    expected_request_revision,
                },
            )
            .expect("approval");
    }

    fn channel_sender() -> mpsc::Sender<ThctlInstanceChannelFrame> {
        mpsc::channel(8).0
    }

    #[test]
    fn first_decision_resolves_the_invitation_for_every_control_plane() {
        let (service, _) = fixture();
        let request = service.request_connection("session_x").expect("request");
        assert_eq!(
            service.snapshot_for("cp_a").unwrap().pending_requests.len(),
            1
        );
        assert_eq!(
            service.snapshot_for("cp_b").unwrap().pending_requests.len(),
            1
        );
        approve(&service, "cp_a", "Alpha", &request.request_ref, 0);
        assert_eq!(
            service.snapshot_for("cp_a").unwrap().pending_requests.len(),
            0
        );
        assert_eq!(
            service.snapshot_for("cp_b").unwrap().pending_requests.len(),
            0,
            "A's approval consumed the invitation for B"
        );
        assert_eq!(
            service.snapshot_for("cp_b").unwrap().connections[0].control_plane_id,
            "cp_a"
        );
        assert_eq!(
            service.request_outcome(&request.request_ref).unwrap().state,
            ThctlRequestOutcomeState::Decided
        );
        let stale = service
            .decide(
                "cp_b",
                "Bravo",
                &request.request_ref,
                &ThctlInstanceConnectionDecision {
                    decision: ThctlInstanceConnectionDecisionKind::Approve,
                    expected_generation: service.generation().to_string(),
                    expected_request_revision: 1,
                },
            )
            .expect_err("B no longer decides the resolved invitation");
        assert_eq!(stale.code, "THCTL_CONNECTION_REQUEST_STALE");
    }

    #[test]
    fn denial_resolves_the_invitation_for_every_control_plane_without_authorizing() {
        let (service, _) = fixture();
        let request = service.request_connection("session_x").expect("request");
        service
            .decide(
                "cp_a",
                "Alpha",
                &request.request_ref,
                &ThctlInstanceConnectionDecision {
                    decision: ThctlInstanceConnectionDecisionKind::Deny,
                    expected_generation: service.generation().to_string(),
                    expected_request_revision: 0,
                },
            )
            .expect("denial");
        assert!(service
            .snapshot_for("cp_a")
            .unwrap()
            .pending_requests
            .is_empty());
        assert!(service
            .snapshot_for("cp_b")
            .unwrap()
            .pending_requests
            .is_empty());
        assert!(service.snapshot_for("cp_b").unwrap().connections.is_empty());
        let outcome = service.request_outcome(&request.request_ref).unwrap();
        assert_eq!(outcome.state, ThctlRequestOutcomeState::Decided);
        assert_eq!(outcome.decisions.len(), 1);
        assert_eq!(
            outcome.decisions[0].decision,
            ThctlInstanceConnectionDecisionKind::Deny
        );
        let stale = service
            .decide(
                "cp_b",
                "Bravo",
                &request.request_ref,
                &ThctlInstanceConnectionDecision {
                    decision: ThctlInstanceConnectionDecisionKind::Approve,
                    expected_generation: service.generation().to_string(),
                    expected_request_revision: 1,
                },
            )
            .expect_err("B cannot approve a denied invitation");
        assert_eq!(stale.code, "THCTL_CONNECTION_REQUEST_STALE");
    }

    #[test]
    fn duplicate_approval_and_stale_generation_are_rejected() {
        let (service, _) = fixture();
        let request = service.request_connection("session_x").expect("request");
        approve(&service, "cp_a", "Alpha", &request.request_ref, 0);
        let duplicate = service
            .decide(
                "cp_a",
                "Alpha",
                &request.request_ref,
                &ThctlInstanceConnectionDecision {
                    decision: ThctlInstanceConnectionDecisionKind::Approve,
                    expected_generation: service.generation().to_string(),
                    expected_request_revision: 1,
                },
            )
            .expect_err("duplicate approval");
        assert_eq!(duplicate.code, "THCTL_CONNECTION_ALREADY_DECIDED");
        let stale = service
            .decide(
                "cp_b",
                "Bravo",
                &request.request_ref,
                &ThctlInstanceConnectionDecision {
                    decision: ThctlInstanceConnectionDecisionKind::Approve,
                    expected_generation: "generation_old".to_string(),
                    expected_request_revision: 0,
                },
            )
            .expect_err("stale generation");
        assert_eq!(stale.code, "THCTL_CONNECTION_GENERATION_STALE");
    }

    #[test]
    fn denial_does_not_authorize_but_active_connect_authorizes_without_approval() {
        let (service, _) = fixture();
        let request = service.request_connection("session_x").expect("request");
        service
            .decide(
                "cp_a",
                "Alpha",
                &request.request_ref,
                &ThctlInstanceConnectionDecision {
                    decision: ThctlInstanceConnectionDecisionKind::Deny,
                    expected_generation: service.generation().to_string(),
                    expected_request_revision: 0,
                },
            )
            .expect("denial");

        let denied = match service.attach_channel("cp_a", "Alpha", None, channel_sender()) {
            Ok(_) => panic!("denied Control Plane must not attach"),
            Err(error) => error,
        };
        assert_eq!(denied.code, "THCTL_CONNECTION_AUTHORIZATION_REQUIRED");
        service
            .connect(
                "cp_b",
                "Bravo",
                &ThctlInstanceConnectionConnectAuthorize {
                    expected_generation: service.generation().to_string(),
                    display_name: "Bravo".to_string(),
                    address: None,
                },
            )
            .expect("active connect authorizes without another approval");
        service
            .attach_channel("cp_b", "Bravo", None, channel_sender())
            .expect("connected Control Plane attaches");
        let snapshot = service.snapshot_for("cp_b").expect("snapshot");
        assert!(snapshot.pending_requests.is_empty());
        assert_eq!(snapshot.connections.len(), 1);
        assert_eq!(snapshot.connections[0].control_plane_id, "cp_b");
    }

    #[test]
    fn a_new_channel_replaces_only_the_same_control_planes_previous_channel() {
        let (service, _) = fixture();
        let request = service.request_connection("session_x").expect("request");
        approve(&service, "cp_a", "Alpha", &request.request_ref, 0);
        let first = service
            .attach_channel("cp_a", "Alpha", None, channel_sender())
            .expect("first channel");
        let second = service
            .attach_channel("cp_a", "Alpha", None, channel_sender())
            .expect("replacement channel");
        assert_eq!(
            first.close.borrow().clone().map(|close| close.code),
            Some(4001)
        );
        assert!(second.close.borrow().is_none());
        assert!(!service.detach_channel("cp_a", first.channel_id));
        assert!(service.detach_channel("cp_a", second.channel_id));
        assert_eq!(
            service.snapshot_for("cp_b").unwrap().connections[0]
                .connection
                .state,
            ThctlInstanceConnectionState::Disconnected
        );
    }

    #[test]
    fn channel_generation_and_revision_are_authoritative_per_control_plane() {
        let (service, _) = fixture();
        let request = service.request_connection("session_x").expect("request");
        approve(&service, "cp_a", "Alpha", &request.request_ref, 0);
        service
            .connect(
                "cp_b",
                "Bravo",
                &ThctlInstanceConnectionConnectAuthorize {
                    expected_generation: service.generation().to_string(),
                    display_name: "Bravo".to_string(),
                    address: None,
                },
            )
            .expect("connect b");
        let attachment_a = service
            .attach_channel("cp_a", "Alpha", None, channel_sender())
            .expect("attach a");
        assert_eq!(
            service
                .snapshot_for("cp_b")
                .unwrap()
                .connections
                .iter()
                .find(|connection| connection.control_plane_id == "cp_a")
                .unwrap()
                .connection
                .state,
            ThctlInstanceConnectionState::Connected
        );
        assert!(service.detach_channel("cp_a", attachment_a.channel_id));
        assert!(!service.detach_channel("cp_a", attachment_a.channel_id));
        assert_eq!(
            service
                .snapshot_for("cp_b")
                .unwrap()
                .connections
                .iter()
                .find(|connection| connection.control_plane_id == "cp_a")
                .unwrap()
                .connection
                .state,
            ThctlInstanceConnectionState::Disconnected
        );
    }

    #[test]
    fn revoking_one_control_plane_keeps_other_channels() {
        let (service, _) = fixture();
        let request = service.request_connection("session_x").expect("request");
        approve(&service, "cp_a", "Alpha", &request.request_ref, 0);
        service
            .connect(
                "cp_b",
                "Bravo",
                &ThctlInstanceConnectionConnectAuthorize {
                    expected_generation: service.generation().to_string(),
                    display_name: "Bravo".to_string(),
                    address: None,
                },
            )
            .expect("connect b");
        let attachment_a = service
            .attach_channel("cp_a", "Alpha", None, channel_sender())
            .expect("attach a");
        let attachment_b = service
            .attach_channel("cp_b", "Bravo", None, channel_sender())
            .expect("attach b");
        let authorization = service
            .snapshot_for("cp_a")
            .unwrap()
            .connections
            .into_iter()
            .find(|connection| connection.control_plane_id == "cp_a")
            .expect("authorization");
        service
            .revoke(
                "cp_a",
                &ThctlInstanceConnectionRevoke {
                    expected_generation: service.generation().to_string(),
                    expected_authorization_revision: authorization.authorization_revision,
                },
            )
            .expect("revoke");
        assert_eq!(
            attachment_a.close.borrow().clone().map(|close| close.code),
            Some(4002)
        );
        assert_eq!(
            service
                .snapshot_for("cp_b")
                .unwrap()
                .connections
                .iter()
                .find(|connection| connection.control_plane_id == "cp_b")
                .unwrap()
                .connection
                .generation,
            1
        );
        assert!(service.detach_channel("cp_b", attachment_b.channel_id));
    }

    #[test]
    fn sessions_share_one_invitation_and_the_last_waiter_close_cancels_it() {
        let (service, _) = fixture();
        let first = service.request_connection("session_x").expect("first");
        let second = service.request_connection("session_y").expect("second");
        assert_eq!(first.request_ref, second.request_ref);
        assert_eq!(
            service.snapshot_for("cp_a").unwrap().pending_requests.len(),
            1
        );
        assert_eq!(
            service.snapshot_for("cp_a").unwrap().pending_requests[0].requester_session_id,
            "session_x"
        );
        assert_eq!(
            service
                .latest_request_for_session("session_y")
                .unwrap()
                .request_ref,
            first.request_ref
        );

        assert_eq!(service.cleanup_session("session_x"), 0);
        assert_eq!(
            service.snapshot_for("cp_a").unwrap().pending_requests.len(),
            1
        );
        assert!(service.latest_request_for_session("session_x").is_none());
        assert_eq!(
            service
                .latest_request_for_session("session_y")
                .unwrap()
                .request_ref,
            first.request_ref
        );

        assert_eq!(service.cleanup_session("session_y"), 1);
        assert_eq!(
            service.snapshot_for("cp_a").unwrap().pending_requests.len(),
            0
        );
        assert_eq!(
            service.request_outcome(&first.request_ref).unwrap().state,
            ThctlRequestOutcomeState::Cancelled
        );
        assert_ne!(
            service.request_connection("session_x").unwrap().request_ref,
            first.request_ref
        );
    }

    #[test]
    fn pending_invitation_expires_after_the_approval_window() {
        let (service, now) = fixture();
        let request = service.request_connection("session_x").expect("request");
        *now.lock().unwrap() += THCTL_INSTANCE_CONNECTION_REQUEST_TTL + ChronoDuration::seconds(1);
        assert_eq!(
            service.snapshot_for("cp_a").unwrap().pending_requests.len(),
            0
        );
        assert_eq!(
            service.request_outcome(&request.request_ref).unwrap().state,
            ThctlRequestOutcomeState::Expired
        );
    }

    #[test]
    fn active_connect_reuses_authorization_and_hides_the_invitation() {
        let (service, _) = fixture();
        let invitation = service.request_connection("session_x").expect("request");
        let request = ThctlInstanceConnectionConnectAuthorize {
            expected_generation: service.generation().to_string(),
            display_name: "Alpha".to_string(),
            address: Some("192.168.139.109".to_string()),
        };
        let first = service
            .connect("cp_a", "Alpha", &request)
            .expect("active connect");
        assert_eq!(first.authorization_revision, 1);
        assert_eq!(
            service.snapshot_for("cp_a").unwrap().connections[0]
                .address
                .as_deref(),
            Some("192.168.139.109")
        );
        assert_eq!(
            service.snapshot_for("cp_a").unwrap().pending_requests.len(),
            0
        );
        assert_eq!(
            service.snapshot_for("cp_b").unwrap().pending_requests.len(),
            0,
            "connecting one Control Plane consumed the invitation"
        );
        assert_eq!(
            service
                .request_outcome(&invitation.request_ref)
                .unwrap()
                .state,
            ThctlRequestOutcomeState::Decided
        );

        let repeated = service
            .connect("cp_a", "Alpha", &request)
            .expect("repeated active connect");
        assert_eq!(repeated.authorization_revision, 1);
        assert_eq!(repeated.authorized_at, first.authorized_at);
        assert_eq!(service.snapshot_for("cp_a").unwrap().connections.len(), 1);
    }

    #[test]
    fn continuation_requires_the_approved_target_and_expires_independently() {
        let (service, now) = fixture();
        let request = service.request_connection("session_x").unwrap();
        let read = || service.continuation_state(&request.request_ref, "session_x");
        *now.lock().unwrap() += THCTL_INSTANCE_CONNECTION_REQUEST_TTL - ChronoDuration::seconds(1);
        assert_eq!(read().unwrap().remaining_ms, 1000);
        approve(&service, "cp_a", "Alpha", &request.request_ref, 0);
        *now.lock().unwrap() += ChronoDuration::seconds(2);
        assert_eq!(read().unwrap().remaining_ms, 58_000);
        service
            .connect(
                "cp_b",
                "Bravo",
                &ThctlInstanceConnectionConnectAuthorize {
                    expected_generation: service.generation().to_string(),
                    display_name: "Bravo".to_string(),
                    address: None,
                },
            )
            .unwrap();
        let (sender, _receiver) = mpsc::channel(8);
        service
            .attach_channel("cp_b", "Bravo", None, sender.clone())
            .unwrap();
        assert!(!read().unwrap().ready);
        service
            .attach_channel("cp_a", "Alpha", None, sender)
            .unwrap();
        assert!(!read().unwrap().ready);
        service
            .set_default_control_plane(
                "cp_a",
                &ThctlInstanceConnectionDefault {
                    expected_generation: service.generation().to_string(),
                    expected_default_revision: 0,
                },
            )
            .unwrap();
        assert!(read().unwrap().ready);
        *now.lock().unwrap() += ChronoDuration::seconds(58);
        assert!(read().is_none());
        assert_eq!(service.authorized_connections().len(), 2);
    }

    #[test]
    fn default_control_plane_selection_is_revisioned_and_cleared_on_revoke() {
        let (service, _) = fixture();
        let request = service.request_connection("session_x").expect("request");
        approve(&service, "cp_a", "Alpha", &request.request_ref, 0);
        service
            .connect(
                "cp_b",
                "Bravo",
                &ThctlInstanceConnectionConnectAuthorize {
                    expected_generation: service.generation().to_string(),
                    display_name: "Bravo".to_string(),
                    address: None,
                },
            )
            .expect("connect b");

        let first = service
            .set_default_control_plane(
                "cp_a",
                &ThctlInstanceConnectionDefault {
                    expected_generation: service.generation().to_string(),
                    expected_default_revision: 0,
                },
            )
            .expect("default a");
        assert_eq!(first.default_revision, 1);
        assert_eq!(service.default_control_plane_id().as_deref(), Some("cp_a"));
        let snapshot = service.snapshot_for("cp_b").unwrap();
        assert_eq!(snapshot.default_control_plane_id.as_deref(), Some("cp_a"));
        assert_eq!(snapshot.default_control_plane_revision, 1);

        let repeated = service
            .set_default_control_plane(
                "cp_a",
                &ThctlInstanceConnectionDefault {
                    expected_generation: service.generation().to_string(),
                    expected_default_revision: 1,
                },
            )
            .expect("idempotent default a");
        assert_eq!(repeated.default_revision, 1);
        assert_eq!(repeated.snapshot_revision, snapshot.revision);

        let stale = service
            .set_default_control_plane(
                "cp_a",
                &ThctlInstanceConnectionDefault {
                    expected_generation: service.generation().to_string(),
                    expected_default_revision: 0,
                },
            )
            .expect_err("stale default revision");
        assert_eq!(stale.code, "THCTL_CONNECTION_DEFAULT_STALE");

        let switched = service
            .set_default_control_plane(
                "cp_b",
                &ThctlInstanceConnectionDefault {
                    expected_generation: service.generation().to_string(),
                    expected_default_revision: 1,
                },
            )
            .expect("default b");
        assert_eq!(switched.default_revision, 2);

        let authorization_b = service
            .snapshot_for("cp_b")
            .unwrap()
            .connections
            .into_iter()
            .find(|connection| connection.control_plane_id == "cp_b")
            .expect("authorization b");
        service
            .revoke(
                "cp_b",
                &ThctlInstanceConnectionRevoke {
                    expected_generation: service.generation().to_string(),
                    expected_authorization_revision: authorization_b.authorization_revision,
                },
            )
            .expect("revoke b");
        let after_revoke = service.snapshot_for("cp_a").unwrap();
        assert_eq!(after_revoke.default_control_plane_id, None);
        assert_eq!(after_revoke.default_control_plane_revision, 3);
        assert_eq!(service.default_control_plane_id(), None);
    }
}

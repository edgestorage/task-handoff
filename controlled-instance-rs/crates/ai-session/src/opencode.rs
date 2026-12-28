use crate::references::{append_reference_paths, resolve_references, ResolvedReferences};
use crate::skill_mentions::{normalize_opencode_skill_candidates, skill_invocation_names};
use crate::{
    ai_session_title_output_schema, ai_session_title_prompt, parse_ai_session_title, AiSession,
    AiSessionControlProvider, AiSessionModelSelection, AiSessionModelSelectionIntent,
    AiSessionModelSelectionResolver, AiSessionPermissionMode, AiSessionTitleGenerator,
    AiSessionTitleInput, ProviderAction, ProviderAttachmentSource, ProviderCreateInput,
    ProviderCreateResult, ProviderError, ProviderEvent, ProviderForkInput, ProviderMessage,
    ProviderResumeResult,
};
use async_trait::async_trait;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use chrono::{DateTime, SecondsFormat, Utc};
use controlled_instance_core::text::{truncate_utf16, utf16_len};
use controlled_instance_protocol::{
    AiSessionAttachmentKind, AiSessionConversationAttachment, AiSessionHierarchyCapabilities,
    AiSessionMentionCapabilities, AiSessionMentionCatalog, AiSessionMentionDiagnosticCategory,
    AiSessionMentionKind, AiSessionModelSelectionCapabilities, AiSessionProviderActions,
    AiSessionProviderCapability, AiSessionProviderTimelineCapabilities,
    AiSessionReasoningEffortCapabilities, AiSessionTimeline, AiSessionTimelineActivityStatus,
    AiSessionTimelineItem, AiSessionTurnTimeline, AI_SESSION_AGENT_TOOL_NAMES,
};
use futures_util::StreamExt;
use reqwest::{Client, Method, StatusCode, Url};
use serde_json::{json, Map, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Arc, RwLock, Weak,
    },
    time::Duration,
};
use tokio::{
    sync::{broadcast, mpsc},
    task::JoinHandle,
};

const OPENCODE_REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const OPENCODE_RECONCILE_DELAY: Duration = Duration::from_millis(25);
const OPENCODE_RECONNECT_BASE: Duration = Duration::from_millis(250);
const OPENCODE_RECONNECT_MAX: Duration = Duration::from_secs(10);
const OPENCODE_MAX_PENDING_PART_DELTA_UNITS: usize = 1_000_000;
const OPENCODE_MAX_PENDING_PART_DELTAS: usize = 500;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenCodeConnection {
    pub endpoint: String,
    pub headers: BTreeMap<String, String>,
}

/// Returns provider session ids that were explicitly closed by this instance.
/// OpenCode cannot unarchive a session, so discovery must not re-adopt ids that
/// are already recorded as closed history.
pub type OpenCodeClosedSessionIds = Arc<dyn Fn() -> HashSet<String> + Send + Sync>;

/// Active AI Sessions that already own a provider session. Discovery uses this
/// source to converge sessions persisted across an instance restart, before the
/// provider has rebuilt any in-memory projection for them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenCodeTrackedSession {
    pub provider_session_id: String,
    pub cwd: String,
}

pub type OpenCodeTrackedSessions = Arc<dyn Fn() -> Vec<OpenCodeTrackedSession> + Send + Sync>;

impl crate::AiSessionRuntime {
    pub fn tracked_opencode_sessions(&self) -> Vec<OpenCodeTrackedSession> {
        let sessions = self
            .sessions
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut canonical = HashMap::<&str, &AiSession>::new();
        for session in sessions
            .values()
            .filter(|session| session.agent == "opencode")
        {
            let Some(id) = session.provider_session_id.as_deref() else {
                continue;
            };
            if canonical
                .get(id)
                .is_none_or(|current| crate::better_canonical_session(session, current))
            {
                canonical.insert(id, session);
            }
        }
        canonical
            .into_iter()
            .filter_map(|(id, session)| {
                Some(OpenCodeTrackedSession {
                    provider_session_id: id.to_string(),
                    cwd: session.cwd.clone()?,
                })
            })
            .collect()
    }
}

type ConversationAttachmentResolver =
    dyn Fn(&str, &str) -> Vec<AiSessionConversationAttachment> + Send + Sync;
type MessageAttachmentResolver<'a> = dyn Fn(&str) -> Vec<AiSessionConversationAttachment> + 'a;

pub trait OpenCodeModelSelectionProjector: Send + Sync {
    fn project_model_selection(
        &self,
        provider_id: &str,
        model_id: &str,
    ) -> Option<AiSessionModelSelection>;
}

#[async_trait]
pub trait OpenCodeConnectionProvider: Send + Sync {
    async fn connection(&self) -> Result<OpenCodeConnection, ProviderError>;

    fn workspace_roots(&self) -> Vec<PathBuf>;
}

#[derive(Clone)]
pub struct OpenCodeClient {
    connections: Arc<dyn OpenCodeConnectionProvider>,
    http: Client,
    event_http: Client,
}

impl OpenCodeClient {
    pub fn new(connections: Arc<dyn OpenCodeConnectionProvider>) -> Self {
        Self {
            connections,
            http: Client::builder()
                .timeout(OPENCODE_REQUEST_TIMEOUT)
                .build()
                .expect("OpenCode HTTP client"),
            event_http: Client::builder()
                .build()
                .expect("OpenCode event stream client"),
        }
    }

    async fn health(&self) -> Result<Value, ProviderError> {
        self.request(Method::GET, "/global/health", None, &[], None)
            .await
    }

    async fn get_session(&self, session_id: &str, directory: &str) -> Result<Value, ProviderError> {
        self.request(
            Method::GET,
            &format!("/session/{}", encode_path(session_id)),
            Some(directory),
            &[],
            None,
        )
        .await
    }

    async fn status(&self, directory: &str) -> Result<Value, ProviderError> {
        self.request(Method::GET, "/session/status", Some(directory), &[], None)
            .await
    }

    async fn messages(
        &self,
        session_id: &str,
        directory: &str,
    ) -> Result<Vec<Value>, ProviderError> {
        let value = self
            .request(
                Method::GET,
                &format!("/session/{}/message", encode_path(session_id)),
                Some(directory),
                &[("limit".to_string(), "1000".to_string())],
                None,
            )
            .await?;
        Ok(value.as_array().cloned().unwrap_or_default())
    }

    async fn permissions(&self, directory: &str) -> Result<Vec<Value>, ProviderError> {
        let value = self
            .request(Method::GET, "/permission", Some(directory), &[], None)
            .await?;
        Ok(value.as_array().cloned().unwrap_or_default())
    }

    async fn list_global_sessions(
        &self,
        cursor: Option<&str>,
    ) -> Result<(Vec<Value>, Option<String>), ProviderError> {
        let mut query = vec![
            ("archived".to_string(), "false".to_string()),
            ("limit".to_string(), "100".to_string()),
        ];
        if let Some(cursor) = cursor {
            query.push(("cursor".to_string(), cursor.to_string()));
        }
        let (value, next_cursor) = self
            .request_page(Method::GET, "/experimental/session", None, &query, None)
            .await?;
        let sessions = value
            .get("data")
            .and_then(Value::as_array)
            .or_else(|| value.as_array())
            .cloned()
            .unwrap_or_default();
        let next_cursor = next_cursor.or_else(|| {
            value
                .get("nextCursor")
                .and_then(Value::as_str)
                .map(ToString::to_string)
        });
        Ok((sessions, next_cursor))
    }

    async fn list_sessions(&self, directory: &str) -> Result<Vec<Value>, ProviderError> {
        let value = self
            .request(
                Method::GET,
                "/session",
                Some(directory),
                &[
                    ("scope".to_string(), "project".to_string()),
                    ("limit".to_string(), "100".to_string()),
                ],
                None,
            )
            .await?;
        Ok(value.as_array().cloned().unwrap_or_default())
    }

    async fn create_session(
        &self,
        directory: &str,
        model: Option<&OpenCodeModelRef>,
        permission: Option<Vec<Value>>,
    ) -> Result<Value, ProviderError> {
        let mut body = Map::new();
        if let Some(model) = model {
            body.insert("model".to_string(), model.model_body());
        }
        if let Some(permission) = permission {
            body.insert("permission".to_string(), Value::Array(permission));
        }
        self.request(
            Method::POST,
            "/session",
            Some(directory),
            &[],
            Some(Value::Object(body)),
        )
        .await
    }

    async fn update_session(
        &self,
        session_id: &str,
        directory: &str,
        body: Value,
    ) -> Result<Value, ProviderError> {
        self.request(
            Method::PATCH,
            &format!("/session/{}", encode_path(session_id)),
            Some(directory),
            &[],
            Some(body),
        )
        .await
    }

    async fn archive_session(
        &self,
        session_id: &str,
        directory: &str,
    ) -> Result<Value, ProviderError> {
        self.update_session(
            session_id,
            directory,
            json!({ "time": { "archived": Utc::now().timestamp_millis() } }),
        )
        .await
    }

    async fn rename_session(
        &self,
        session_id: &str,
        directory: &str,
        title: &str,
    ) -> Result<Value, ProviderError> {
        self.update_session(session_id, directory, json!({ "title": title }))
            .await
    }

    async fn delete_session(
        &self,
        session_id: &str,
        directory: &str,
    ) -> Result<Value, ProviderError> {
        self.request(
            Method::DELETE,
            &format!("/session/{}", encode_path(session_id)),
            Some(directory),
            &[],
            None,
        )
        .await
    }

    async fn fork_session(
        &self,
        session_id: &str,
        directory: &str,
        message_id: Option<&str>,
    ) -> Result<Value, ProviderError> {
        self.request(
            Method::POST,
            &format!("/session/{}/fork", encode_path(session_id)),
            Some(directory),
            &[],
            Some(message_id.map_or_else(|| json!({}), |id| json!({ "messageID": id }))),
        )
        .await
    }

    async fn abort(&self, session_id: &str, directory: &str) -> Result<Value, ProviderError> {
        self.request(
            Method::POST,
            &format!("/session/{}/abort", encode_path(session_id)),
            Some(directory),
            &[],
            None,
        )
        .await
    }

    async fn prompt_async(
        &self,
        session_id: &str,
        directory: &str,
        message_id: &str,
        parts: Vec<Value>,
        model: Option<&OpenCodeModelRef>,
        system: Option<&str>,
    ) -> Result<(), ProviderError> {
        let mut body = Map::new();
        body.insert("messageID".to_string(), json!(message_id));
        body.insert("parts".to_string(), Value::Array(parts));
        if let Some(model) = model {
            let mut model_body = Map::new();
            model_body.insert("providerID".to_string(), json!(model.provider_id));
            model_body.insert("modelID".to_string(), json!(model.model_id));
            if let Some(variant) = model.variant.as_deref() {
                model_body.insert("variant".to_string(), json!(variant));
            }
            body.insert("model".to_string(), Value::Object(model_body));
        }
        if let Some(system) = system.filter(|value| !value.is_empty()) {
            body.insert("system".to_string(), Value::String(system.to_string()));
        }
        self.request(
            Method::POST,
            &format!("/session/{}/prompt_async", encode_path(session_id)),
            Some(directory),
            &[],
            Some(Value::Object(body)),
        )
        .await
        .map(|_| ())
    }

    async fn skills(&self, directory: &str) -> Result<Vec<Value>, ProviderError> {
        let value = self
            .request(Method::GET, "/skill", Some(directory), &[], None)
            .await?;
        value.as_array().cloned().ok_or_else(|| {
            ProviderError::bad_gateway(
                "OPENCODE_SKILL_CATALOG_INVALID",
                "OpenCode returned an invalid skill catalog.",
            )
        })
    }

    async fn command(
        &self,
        session_id: &str,
        directory: &str,
        message_id: &str,
        command: &str,
        arguments: &str,
        parts: Vec<Value>,
        model: Option<&OpenCodeModelRef>,
    ) -> Result<(), ProviderError> {
        let mut body = Map::new();
        body.insert("messageID".to_string(), json!(message_id));
        body.insert("command".to_string(), json!(command));
        body.insert("arguments".to_string(), json!(arguments));
        if !parts.is_empty() {
            body.insert("parts".to_string(), Value::Array(parts));
        }
        if let Some(model) = model {
            body.insert(
                "model".to_string(),
                json!(format!("{}/{}", model.provider_id, model.model_id)),
            );
            if let Some(variant) = model.variant.as_deref() {
                body.insert("variant".to_string(), json!(variant));
            }
        }
        self.request(
            Method::POST,
            &format!("/session/{}/command", encode_path(session_id)),
            Some(directory),
            &[],
            Some(Value::Object(body)),
        )
        .await
        .map(|_| ())
    }

    async fn reply_permission(
        &self,
        request_id: &str,
        directory: &str,
        reply: &str,
    ) -> Result<Value, ProviderError> {
        self.request(
            Method::POST,
            &format!("/permission/{}/reply", encode_path(request_id)),
            Some(directory),
            &[],
            Some(json!({ "reply": reply })),
        )
        .await
    }

    async fn request(
        &self,
        method: Method,
        path: &str,
        directory: Option<&str>,
        query: &[(String, String)],
        body: Option<Value>,
    ) -> Result<Value, ProviderError> {
        self.request_page(method, path, directory, query, body)
            .await
            .map(|(data, _)| data)
    }

    async fn request_page(
        &self,
        method: Method,
        path: &str,
        directory: Option<&str>,
        query: &[(String, String)],
        body: Option<Value>,
    ) -> Result<(Value, Option<String>), ProviderError> {
        let connection = self.connections.connection().await?;
        let mut url = Url::parse(&format!(
            "{}{}",
            connection.endpoint.trim_end_matches('/'),
            path
        ))
        .map_err(|error| {
            ProviderError::bad_gateway("OPENCODE_SERVER_UNAVAILABLE", error.to_string())
        })?;
        if let Some(directory) = directory {
            url.query_pairs_mut().append_pair("directory", directory);
        }
        for (name, value) in query {
            url.query_pairs_mut().append_pair(name, value);
        }
        let mut request = self
            .http
            .request(method.clone(), url)
            .header("accept", "application/json");
        for (name, value) in &connection.headers {
            request = request.header(name, value);
        }
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request
            .send()
            .await
            .map_err(|error| opencode_request_error(format!("OpenCode request failed: {error}")))?;
        let status = response.status();
        let next_cursor = response
            .headers()
            .get("x-next-cursor")
            .and_then(|value| value.to_str().ok())
            .map(ToString::to_string);
        let text = response.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(http_error(method.as_str(), path, status, &text));
        }
        if text.trim().is_empty() {
            return Ok((Value::Null, next_cursor));
        }
        serde_json::from_str::<Value>(&text)
            .map(|value| (value, next_cursor))
            .map_err(|error| {
                ProviderError::new(
                    "AI_SESSION_CONTROL_FAILED",
                    format!("OpenCode returned malformed JSON for {path}: {error}"),
                    400,
                )
            })
    }
}

fn http_error(_method: &str, _path: &str, status: StatusCode, text: &str) -> ProviderError {
    let message = raw_bounded(text, 4000)
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| format!("OpenCode returned HTTP {}.", status.as_u16()));
    ProviderError::new("AI_SESSION_CONTROL_FAILED", message, status.as_u16())
}

fn opencode_request_error(message: String) -> ProviderError {
    ProviderError::new("AI_SESSION_CONTROL_FAILED", message, 400)
}

#[derive(Debug, Clone)]
struct OpenCodeModelRef {
    provider_id: String,
    model_id: String,
    variant: Option<String>,
}

impl OpenCodeModelRef {
    fn model_body(&self) -> Value {
        let mut body = Map::new();
        body.insert("id".to_string(), json!(self.model_id));
        body.insert("providerID".to_string(), json!(self.provider_id));
        if let Some(variant) = self.variant.as_deref() {
            body.insert("variant".to_string(), json!(variant));
        }
        Value::Object(body)
    }
}

#[derive(Debug, Clone, Default)]
struct PendingSettings {
    model_selection: Option<AiSessionModelSelection>,
    reasoning_effort: Option<String>,
}

#[derive(Debug, Clone, Default)]
struct OpenCodeProjection {
    title: String,
    cwd: String,
    lifecycle: String,
    phase: String,
    active_turn_id: Option<String>,
    last_message: Option<String>,
    last_message_item_id: Option<String>,
    error: Option<String>,
    summary: Option<String>,
    model_selection: Option<AiSessionModelSelection>,
    reasoning_effort: Option<String>,
    pending_permission_id: Option<String>,
    parent_provider_session_id: Option<String>,
    timeline: Vec<AiSessionTimelineItem>,
    turns: Vec<Value>,
    current_tool: Option<Value>,
    active_tool_count: u64,
    part_turns: HashMap<String, (String, String, String)>,
    reasoning_outputs: HashMap<String, crate::timeline::ActivityOutputStream>,
    message_turns: HashMap<String, String>,
    assistant_message_ids: HashSet<String>,
}

#[derive(Debug, Clone)]
struct PendingPartDelta {
    part_id: String,
    message_id: String,
    chunks: Vec<String>,
    size: usize,
}

#[derive(Debug, Clone)]
struct RetryActivity {
    turn_id: String,
    message: String,
    completed: bool,
}

#[derive(Debug, Default)]
struct OpenCodeAuxState {
    pending_part_deltas: HashMap<String, Vec<PendingPartDelta>>,
    retry_activities: HashMap<String, Vec<RetryActivity>>,
    terminal_errors: HashMap<String, String>,
    armed_title_sessions: HashSet<String>,
    attempted_title_sessions: HashSet<String>,
    title_generations: HashMap<String, u64>,
}

const BRIEF_TOOL_UPDATES: &str = "Before every tool call, write one short sentence in the user's language describing your next action. Immediately call the tool in the same response without waiting for confirmation. Never chain tool calls silently; briefly announce each new step. This overrides default instructions to skip preambles or minimize output.";

pub struct OpenCodeSessionProvider {
    client: OpenCodeClient,
    events: broadcast::Sender<ProviderEvent>,
    directories: RwLock<HashMap<String, String>>,
    projections: RwLock<HashMap<String, OpenCodeProjection>>,
    pending_settings: RwLock<HashMap<String, PendingSettings>>,
    aux: RwLock<OpenCodeAuxState>,
    model_selection_projector: RwLock<Option<Arc<dyn OpenCodeModelSelectionProjector>>>,
    model_selection_resolver: RwLock<Option<Arc<dyn AiSessionModelSelectionResolver>>>,
    conversation_attachment_resolver: RwLock<Option<Arc<ConversationAttachmentResolver>>>,
    title_generator: RwLock<Option<Arc<dyn AiSessionTitleGenerator>>>,
    story_instructions: RwLock<HashMap<String, String>>,
    brief_tool_updates: AtomicBool,
    story_instruction_snapshot_path: RwLock<Option<PathBuf>>,
    closed_session_ids: RwLock<Option<OpenCodeClosedSessionIds>>,
    tracked_sessions: RwLock<Option<OpenCodeTrackedSessions>>,
    reconcile_tx: mpsc::UnboundedSender<(String, String)>,
    closed: AtomicBool,
    event_source_started: AtomicBool,
    reconnect_attempt: AtomicU32,
    event_source: std::sync::Mutex<Option<JoinHandle<()>>>,
    refresh_lock: tokio::sync::Mutex<()>,
    self_ref: std::sync::Mutex<Weak<Self>>,
}

impl OpenCodeSessionProvider {
    pub fn new(connections: Arc<dyn OpenCodeConnectionProvider>) -> Arc<Self> {
        let (events, _) = broadcast::channel(1024);
        let (reconcile_tx, reconcile_rx) = mpsc::unbounded_channel();
        let provider = Arc::new(Self {
            client: OpenCodeClient::new(connections),
            events,
            directories: RwLock::new(HashMap::new()),
            projections: RwLock::new(HashMap::new()),
            pending_settings: RwLock::new(HashMap::new()),
            aux: RwLock::new(OpenCodeAuxState::default()),
            model_selection_projector: RwLock::new(None),
            model_selection_resolver: RwLock::new(None),
            conversation_attachment_resolver: RwLock::new(None),
            title_generator: RwLock::new(None),
            story_instructions: RwLock::new(HashMap::new()),
            brief_tool_updates: AtomicBool::new(true),
            story_instruction_snapshot_path: RwLock::new(None),
            closed_session_ids: RwLock::new(None),
            tracked_sessions: RwLock::new(None),
            reconcile_tx,
            closed: AtomicBool::new(false),
            event_source_started: AtomicBool::new(false),
            reconnect_attempt: AtomicU32::new(0),
            event_source: std::sync::Mutex::new(None),
            refresh_lock: tokio::sync::Mutex::new(()),
            self_ref: std::sync::Mutex::new(Weak::new()),
        });
        *provider
            .self_ref
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Arc::downgrade(&provider);
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            let worker = provider.clone();
            runtime.spawn(async move { worker.reconcile_loop(reconcile_rx).await });
        }
        provider
    }

    pub fn set_brief_tool_updates(&self, enabled: bool) {
        self.brief_tool_updates.store(enabled, Ordering::Relaxed);
    }

    #[cfg(test)]
    pub(crate) async fn owner_barrier(&self) {
        let committed = Arc::new(tokio::sync::Notify::new());
        self.events
            .send(ProviderEvent::OwnerBarrier {
                committed: committed.clone(),
            })
            .unwrap();
        tokio::time::timeout(Duration::from_secs(5), committed.notified())
            .await
            .expect("registered owner consumed all prior events");
    }

    pub fn set_conversation_attachment_resolver<F>(&self, resolver: F)
    where
        F: Fn(&str, &str) -> Vec<AiSessionConversationAttachment> + Send + Sync + 'static,
    {
        *self
            .conversation_attachment_resolver
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(Arc::new(resolver));
    }

    pub fn set_model_selection_projector(
        &self,
        projector: Arc<dyn OpenCodeModelSelectionProjector>,
    ) {
        *self
            .model_selection_projector
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(projector);
    }

    pub fn set_model_selection_resolver(&self, resolver: Arc<dyn AiSessionModelSelectionResolver>) {
        *self
            .model_selection_resolver
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(resolver);
    }

    pub fn set_title_generator(&self, generator: Arc<dyn AiSessionTitleGenerator>) {
        *self
            .title_generator
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(generator);
    }

    pub fn set_story_instruction_snapshot_path(&self, path: PathBuf) {
        *self
            .story_instruction_snapshot_path
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(path);
        self.restore_story_instructions();
    }

    pub fn set_closed_session_ids(&self, source: OpenCodeClosedSessionIds) {
        *self
            .closed_session_ids
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(source);
    }

    pub fn set_tracked_sessions(&self, source: OpenCodeTrackedSessions) {
        *self
            .tracked_sessions
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(source);
    }

    async fn ensure_ready(&self) -> Result<(), ProviderError> {
        self.client.health().await?;
        self.start_event_stream();
        Ok(())
    }

    fn start_event_stream(&self) {
        if self.closed.load(Ordering::SeqCst)
            || self.event_source_started.swap(true, Ordering::SeqCst)
        {
            return;
        }
        let provider = self
            .self_ref
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .upgrade();
        if let (Some(provider), Ok(runtime)) = (provider, tokio::runtime::Handle::try_current()) {
            let task = runtime.spawn(async move { provider.event_loop().await });
            *self
                .event_source
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(task);
        } else {
            self.event_source_started.store(false, Ordering::SeqCst);
        }
    }

    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        if let Some(task) = self
            .event_source
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
        {
            task.abort();
        }
    }

    async fn event_loop(self: Arc<Self>) {
        while !self.closed.load(Ordering::SeqCst) {
            match self.consume_events().await {
                Ok(()) => {
                    tracing::debug!("OpenCode event stream ended");
                }
                Err(error) => {
                    tracing::debug!(%error, "OpenCode event stream disconnected");
                }
            }
            let _ = self
                .events
                .send(ProviderEvent::ConnectionChanged { connected: false });
            if self.closed.load(Ordering::SeqCst) {
                break;
            }
            let attempt = self.reconnect_attempt.load(Ordering::Acquire);
            let delay = opencode_reconnect_delay(attempt);
            self.reconnect_attempt
                .store(attempt.saturating_add(1), Ordering::Release);
            tokio::time::sleep(delay).await;
        }
    }

    async fn consume_events(self: &Arc<Self>) -> Result<(), ProviderError> {
        let connection = self.client.connections.connection().await?;
        let mut request = self
            .client
            .event_http
            .get(format!(
                "{}/global/event",
                connection.endpoint.trim_end_matches('/')
            ))
            .header("accept", "text/event-stream");
        for (name, value) in &connection.headers {
            request = request.header(name, value);
        }
        let response = request.send().await.map_err(|error| {
            opencode_request_error(format!("OpenCode event stream failed: {error}"))
        })?;
        if !response.status().is_success() {
            let status = response.status();
            let text = response.text().await.unwrap_or_default();
            return Err(http_error("GET", "/global/event", status, &text));
        }
        let _ = self
            .events
            .send(ProviderEvent::ConnectionChanged { connected: true });
        let mut stream = response.bytes_stream();
        let mut buffer = Vec::new();
        let mut first_frame = true;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|error| {
                ProviderError::new("OPENCODE_EVENT_STREAM_CLOSED", error.to_string(), 503)
            })?;
            buffer.extend_from_slice(&chunk);
            while let Some(frame) = next_sse_frame(&mut buffer) {
                let frame = if std::mem::take(&mut first_frame) {
                    frame.strip_prefix('\u{feff}').unwrap_or(&frame)
                } else {
                    &frame
                };
                let data = frame
                    .lines()
                    .filter_map(|line| line.strip_prefix("data:"))
                    .map(str::trim_start)
                    .collect::<Vec<_>>()
                    .join("\n");
                if data.is_empty() {
                    continue;
                }
                let event = parse_global_event(&data)?;
                self.handle_global_event(event).await;
            }
        }
        Ok(())
    }

    async fn handle_global_event(self: &Arc<Self>, event: Value) {
        self.reconnect_attempt.store(0, Ordering::Release);
        let payload = event.get("payload").unwrap_or(&Value::Null);
        let event_type = payload
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if event_type == "server.connected" {
            if let Err(error) = self.refresh().await {
                tracing::debug!(%error, "OpenCode discovery failed");
            }
            return;
        }
        if event_type == "sync" {
            return;
        }
        let properties = payload
            .get("properties")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let info = properties
            .get("info")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let part = properties
            .get("part")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let Some(session_id) = compact_field(&properties, "sessionID")
            .or_else(|| compact_field(&info, "sessionID"))
            .or_else(|| compact_field(&part, "sessionID"))
            .or_else(|| {
                event_type
                    .starts_with("session.")
                    .then(|| compact_field(&info, "id"))
                    .flatten()
            })
        else {
            return;
        };
        if event_type == "session.deleted" {
            self.emit_provider_lifecycle(&session_id, "cleared");
            self.forget(&session_id);
            return;
        }
        if event_type == "session.updated" && info.get("time").is_some_and(archived_time) {
            self.emit_provider_lifecycle(&session_id, "closed");
            self.forget(&session_id);
            return;
        }
        if event_type == "session.updated" {
            if let Some(title) = info.get("title").and_then(Value::as_str) {
                if !is_default_opencode_session_title(title) {
                    self.cancel_title_generation(&session_id);
                }
            }
        }
        let tracked = std::cell::LazyCell::new(|| self.tracked_sessions_by_id());
        let directory = event
            .get("directory")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToString::to_string)
            .or_else(|| tracked.get(&session_id).map(|session| session.cwd.clone()))
            .or_else(|| {
                self.directories
                    .read()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .get(&session_id)
                    .cloned()
            });
        if let Some(directory) = directory.as_deref() {
            if !in_session_scope(
                directory,
                &self.client.connections.workspace_roots(),
                || tracked.get(&session_id),
            ) {
                return;
            }
            self.directories
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .insert(session_id.clone(), directory.to_string());
        }
        if event_type == "message.part.delta" && !self.publish_part_delta(&session_id, &properties)
        {
            self.buffer_pending_part_delta(&session_id, &properties);
        }
        if event_type == "message.updated" {
            self.observe_message(&session_id, &info);
        }
        if event_type == "message.part.updated" {
            self.observe_part(&session_id, &part);
        }
        if event_type == "session.status" {
            let status = properties
                .get("status")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            match status.get("type").and_then(Value::as_str) {
                Some("retry") => {
                    let message = status
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("OpenCode is retrying the request.");
                    if let Some(projection) = self.projection_for_provider(&session_id) {
                        if let Some(turn_id) = projection.active_turn_id.clone() {
                            self.record_retry_activity(&session_id, &turn_id, message);
                            self.aux
                                .write()
                                .unwrap_or_else(|poisoned| poisoned.into_inner())
                                .terminal_errors
                                .remove(&session_id);
                            let _ = self.events.send(ProviderEvent::TimelineItem {
                                provider_session_id: session_id.clone(),
                                item: retry_activity(&turn_id, message, false),
                            });
                            self.publish_projection_snapshot(&session_id, "running", "thinking");
                        }
                    }
                }
                Some("busy") | Some("idle") => {
                    if let Some(item) = self.complete_retry_activity(&session_id) {
                        let _ = self.events.send(ProviderEvent::TimelineItem {
                            provider_session_id: session_id.clone(),
                            item,
                        });
                    }
                }
                _ => {}
            }
        }
        if event_type == "session.error" {
            if let Some(error) = properties.get("error").and_then(opencode_error_text) {
                self.aux
                    .write()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .terminal_errors
                    .insert(session_id.clone(), error.clone());
                if let Some(item) = self.complete_retry_activity(&session_id) {
                    let _ = self.events.send(ProviderEvent::TimelineItem {
                        provider_session_id: session_id.clone(),
                        item,
                    });
                }
                if let Some(session) = self.projection_for_provider(&session_id) {
                    if let Some(turn_id) = session.active_turn_id.clone() {
                        let _ = self.events.send(ProviderEvent::TurnCompleted {
                            provider_session_id: session_id.clone(),
                            turn_id: Some(turn_id),
                            status: Some("failed".to_string()),
                            error: Some(error),
                            completed_at: Some(now_iso()),
                        });
                    } else {
                        let _ = self.events.send(ProviderEvent::SessionError {
                            provider_session_id: session_id.clone(),
                            error,
                        });
                    }
                }
            }
        }
        if let Some(directory) = directory {
            let _ = self.reconcile_tx.send((session_id, directory));
        }
    }

    fn publish_part_delta(
        &self,
        provider_session_id: &str,
        properties: &Map<String, Value>,
    ) -> bool {
        let Some(part_id) = compact_field(properties, "partID") else {
            return false;
        };
        let Some(message_id) = compact_field(properties, "messageID") else {
            return false;
        };
        let Some(delta) = properties
            .get("delta")
            .and_then(Value::as_str)
            .filter(|value| {
                !value.is_empty() && properties.get("field").and_then(Value::as_str) == Some("text")
            })
            .map(ToString::to_string)
        else {
            return false;
        };
        let projections = self
            .projections
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(projection) = projections.get(provider_session_id) else {
            return false;
        };
        let Some((turn_id, part_message_id, part_type)) = projection.part_turns.get(&part_id)
        else {
            return false;
        };
        if part_message_id != &message_id || !projection.assistant_message_ids.contains(&message_id)
        {
            return false;
        }
        if !matches!(part_type.as_str(), "text" | "reasoning") {
            return false;
        }
        let (turn_id, part_type) = (turn_id.clone(), part_type.clone());
        drop(projections);
        self.emit_part_delta(provider_session_id, &turn_id, &part_id, &part_type, &delta);
        true
    }

    fn buffer_pending_part_delta(
        &self,
        provider_session_id: &str,
        properties: &Map<String, Value>,
    ) {
        let Some(part_id) = compact_field(properties, "partID") else {
            return;
        };
        let Some(message_id) = compact_field(properties, "messageID") else {
            return;
        };
        let Some(delta) = properties
            .get("delta")
            .and_then(Value::as_str)
            .filter(|value| {
                !value.is_empty() && properties.get("field").and_then(Value::as_str) == Some("text")
            })
        else {
            return;
        };
        let is_assistant = self
            .projections
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(provider_session_id)
            .is_some_and(|projection| projection.assistant_message_ids.contains(&message_id));
        if !is_assistant {
            return;
        }
        let mut aux = self
            .aux
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let pending = aux
            .pending_part_deltas
            .entry(provider_session_id.to_string())
            .or_default();
        if let Some(previous) = pending
            .iter_mut()
            .find(|previous| previous.part_id == part_id)
        {
            if previous.message_id != message_id {
                return;
            }
            let remaining = OPENCODE_MAX_PENDING_PART_DELTA_UNITS.saturating_sub(previous.size);
            let chunk = truncate_utf16(delta, remaining);
            previous.size = previous.size.saturating_add(utf16_len(&chunk));
            if !chunk.is_empty() {
                previous.chunks.push(chunk);
            }
        } else {
            let chunk = truncate_utf16(delta, OPENCODE_MAX_PENDING_PART_DELTA_UNITS);
            pending.push(PendingPartDelta {
                part_id,
                message_id,
                size: utf16_len(&chunk),
                chunks: (!chunk.is_empty()).then_some(chunk).into_iter().collect(),
            });
        }
        while pending.len() > OPENCODE_MAX_PENDING_PART_DELTAS {
            pending.remove(0);
        }
    }

    fn emit_part_delta(
        &self,
        provider_session_id: &str,
        turn_id: &str,
        item_id: &str,
        part_type: &str,
        delta: &str,
    ) {
        if delta.is_empty() {
            return;
        }
        match part_type {
            "text" => {
                let _ = self.events.send(ProviderEvent::AgentMessageDelta {
                    provider_session_id: provider_session_id.to_string(),
                    turn_id: turn_id.to_string(),
                    item_id: item_id.to_string(),
                    delta: delta.to_string(),
                });
            }
            "reasoning" => {
                use crate::timeline::ActivityOutputUpdate;
                let mut projections = self
                    .projections
                    .write()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                let Some(projection) = projections.get_mut(provider_session_id) else {
                    return;
                };
                match projection
                    .reasoning_outputs
                    .entry(item_id.to_string())
                    .or_default()
                    .append(delta)
                {
                    ActivityOutputUpdate::Ignored => return,
                    ActivityOutputUpdate::Replacement(output) => {
                        let mut item = activity(
                            item_id.to_string(),
                            turn_id,
                            "reasoning",
                            "Reasoning",
                            Some(AiSessionTimelineActivityStatus::Running),
                            None,
                            Some(output),
                            None,
                            None,
                            None,
                        );
                        if let AiSessionTimelineItem::Activity {
                            output_truncated, ..
                        } = &mut item
                        {
                            *output_truncated = true;
                        }
                        let _ = self.events.send(ProviderEvent::TimelineItem {
                            provider_session_id: provider_session_id.to_string(),
                            item,
                        });
                        return;
                    }
                    ActivityOutputUpdate::Delta => {}
                }
                let _ = self.events.send(ProviderEvent::TimelineItemDelta {
                    provider_session_id: provider_session_id.to_string(),
                    turn_id: turn_id.to_string(),
                    item_id: item_id.to_string(),
                    field: "output".to_string(),
                    delta: delta.to_string(),
                });
            }
            _ => {}
        }
    }

    fn observe_message(&self, provider_session_id: &str, info: &Map<String, Value>) {
        let Some(message_id) = compact_field(info, "id") else {
            return;
        };
        let role = info.get("role").and_then(Value::as_str);
        if role == Some("user") {
            self.aux
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .terminal_errors
                .remove(provider_session_id);
        }
        let turn_id = if role == Some("user") {
            Some(message_id.clone())
        } else if role == Some("assistant") {
            compact_field(info, "parentID").and_then(|parent_id| {
                self.projections
                    .read()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .get(provider_session_id)
                    .and_then(|projection| projection.message_turns.get(&parent_id).cloned())
            })
        } else {
            None
        };
        let Some(turn_id) = turn_id else {
            return;
        };
        if let Some(projection) = self
            .projections
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get_mut(provider_session_id)
        {
            projection.message_turns.insert(message_id.clone(), turn_id);
            if role == Some("assistant") {
                projection.assistant_message_ids.insert(message_id);
            }
        }
    }

    fn observe_part(&self, provider_session_id: &str, part: &Map<String, Value>) {
        let Some(part_id) = compact_field(part, "id") else {
            return;
        };
        let Some(message_id) = compact_field(part, "messageID") else {
            return;
        };
        let Some(part_type) = compact_field(part, "type") else {
            return;
        };
        let turn_id = {
            let mut projections = self
                .projections
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let Some(projection) = projections.get_mut(provider_session_id) else {
                return;
            };
            if !projection.assistant_message_ids.contains(&message_id) {
                return;
            }
            let turn_id = projection
                .part_turns
                .get(&part_id)
                .map(|(turn_id, _, _)| turn_id.clone())
                .or_else(|| projection.message_turns.get(&message_id).cloned());
            if let Some(turn_id) = turn_id.as_ref() {
                if part_type == "reasoning" {
                    projection
                        .reasoning_outputs
                        .insert(part_id.clone(), reasoning_output(part.get("text")));
                }
                projection.part_turns.insert(
                    part_id.clone(),
                    (turn_id.clone(), message_id.clone(), part_type.clone()),
                );
            }
            turn_id
        };
        let Some(turn_id) = turn_id else {
            return;
        };
        let pending = self
            .aux
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .pending_part_deltas
            .get_mut(provider_session_id)
            .and_then(|pending| {
                pending
                    .iter()
                    .position(|item| item.part_id == part_id)
                    .map(|index| pending.remove(index))
            });
        let has_text = part
            .get("text")
            .and_then(Value::as_str)
            .is_some_and(|text| !text.trim().is_empty());
        if let Some(pending) = pending.as_ref().filter(|_| !has_text) {
            if part_type == "text" {
                for chunk in &pending.chunks {
                    self.emit_part_delta(provider_session_id, &turn_id, &part_id, "text", chunk);
                }
            }
        }
        let value = Value::Object(part.clone());
        let item = project_part(&value, &turn_id);
        if let Some(item) = item.as_ref() {
            let _ = self.events.send(ProviderEvent::TimelineItem {
                provider_session_id: provider_session_id.to_string(),
                item: item.clone(),
            });
        }
        if part_type != "text" {
            if let Some(pending) = pending.as_ref().filter(|_| !has_text) {
                if part_type == "reasoning" {
                    for chunk in &pending.chunks {
                        self.emit_part_delta(
                            provider_session_id,
                            &turn_id,
                            &part_id,
                            "reasoning",
                            chunk,
                        );
                    }
                }
            }
        }
    }

    async fn reconcile_loop(
        self: Arc<Self>,
        mut receiver: mpsc::UnboundedReceiver<(String, String)>,
    ) {
        while let Some((session_id, directory)) = receiver.recv().await {
            tokio::time::sleep(OPENCODE_RECONCILE_DELAY).await;
            let mut requests = HashMap::from([(session_id, directory)]);
            while let Ok((session_id, directory)) = receiver.try_recv() {
                requests.insert(session_id, directory);
            }
            for (session_id, directory) in requests {
                if let Err(error) = self.reconcile_and_emit(&session_id, &directory).await {
                    tracing::debug!(provider_session_id = %session_id, %error, "OpenCode reconcile failed");
                }
            }
        }
    }

    pub async fn refresh(self: &Arc<Self>) -> Result<(), ProviderError> {
        let _guard = self.refresh_lock.lock().await;
        self.refresh_all().await
    }

    async fn refresh_all(self: &Arc<Self>) -> Result<(), ProviderError> {
        self.ensure_ready().await?;
        let roots = self.client.connections.workspace_roots();
        let sessions = match self.list_all_global_sessions().await {
            Ok(sessions) => sessions,
            Err(error) => {
                tracing::debug!(%error, "OpenCode global discovery failed; falling back to project discovery");
                let mut sessions = Vec::new();
                for root in &roots {
                    sessions.extend(
                        self.client
                            .list_sessions(root.to_str().unwrap_or_default())
                            .await?,
                    );
                }
                sessions
            }
        };
        let closed = self.closed_provider_session_ids();
        let tracked = self.tracked_sessions_by_id();
        let mut active = HashSet::new();
        for session in sessions {
            let Some(id) = session.get("id").and_then(Value::as_str) else {
                continue;
            };
            let Some(directory) = session.get("directory").and_then(Value::as_str) else {
                continue;
            };
            if session_archived(&session)
                || !in_session_scope(directory, &roots, || tracked.get(id))
            {
                continue;
            }
            if !active.insert(id.to_string())
                || self.is_closed_without_tracked_session(id, &closed, &tracked)
            {
                continue;
            }
            self.directories
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .insert(id.to_string(), directory.to_string());
            self.reconcile_and_emit(id, directory).await?;
        }

        let mut known = HashMap::new();
        for (id, session) in &tracked {
            known.insert(id.clone(), session.cwd.clone());
        }
        for (id, directory) in self
            .directories
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .iter()
        {
            if !tracked.contains_key(id) {
                known.insert(id.clone(), directory.clone());
            }
        }
        for (id, projection) in self
            .projections
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .iter()
        {
            if !tracked.contains_key(id) {
                known.insert(id.clone(), projection.cwd.clone());
            }
        }
        for (id, directory) in known {
            if active.contains(&id) {
                continue;
            }
            match self.client.get_session(&id, &directory).await {
                Ok(session) => {
                    let directory = session
                        .get("directory")
                        .and_then(Value::as_str)
                        .unwrap_or(&directory);
                    if session_archived(&session)
                        || !in_session_scope(directory, &roots, || tracked.get(&id))
                    {
                        self.emit_provider_lifecycle(&id, "closed");
                        self.forget(&id);
                        continue;
                    }
                    self.directories
                        .write()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .insert(id.clone(), directory.to_string());
                    self.reconcile_and_emit(&id, directory).await?;
                }
                Err(error) if error.status_code == 404 => {
                    self.emit_provider_lifecycle(&id, "cleared");
                    self.forget(&id);
                }
                Err(error) => {
                    tracing::debug!(provider_session_id = %id, %error, "OpenCode session convergence failed");
                }
            }
        }
        Ok(())
    }

    async fn list_all_global_sessions(&self) -> Result<Vec<Value>, ProviderError> {
        let mut sessions = Vec::new();
        let mut cursor = None;
        loop {
            let (mut page, next) = self.client.list_global_sessions(cursor.as_deref()).await?;
            sessions.append(&mut page);
            cursor = next;
            if cursor.is_none() {
                return Ok(sessions);
            }
        }
    }

    fn closed_provider_session_ids(&self) -> HashSet<String> {
        self.closed_session_ids
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .as_ref()
            .map(|source| source())
            .unwrap_or_default()
    }

    fn tracked_sessions_by_id(&self) -> HashMap<String, OpenCodeTrackedSession> {
        self.tracked_sessions
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .as_ref()
            .map(|source| {
                source()
                    .into_iter()
                    .map(|session| (session.provider_session_id.clone(), session))
                    .collect()
            })
            .unwrap_or_default()
    }

    fn is_closed_without_tracked_session(
        &self,
        id: &str,
        closed: &HashSet<String>,
        tracked: &HashMap<String, OpenCodeTrackedSession>,
    ) -> bool {
        closed.contains(id) && !tracked.contains_key(id)
    }

    fn emit_provider_lifecycle(&self, provider_session_id: &str, disposition: &str) {
        let _ = self.events.send(ProviderEvent::ProviderSessionLifecycle {
            provider_session_id: provider_session_id.to_string(),
            disposition: disposition.to_string(),
        });
    }

    async fn reconcile_and_emit(
        &self,
        provider_session_id: &str,
        directory: &str,
    ) -> Result<(), ProviderError> {
        self.reconcile_and_emit_inner(provider_session_id, directory, true)
            .await
    }

    async fn reconcile_and_emit_existing(
        &self,
        provider_session_id: &str,
        directory: &str,
    ) -> Result<(), ProviderError> {
        self.reconcile_and_emit_inner(provider_session_id, directory, false)
            .await
    }

    async fn reconcile_and_emit_inner(
        &self,
        provider_session_id: &str,
        directory: &str,
        announce_discovery: bool,
    ) -> Result<(), ProviderError> {
        let closed = self.closed_provider_session_ids();
        let tracked = self.tracked_sessions_by_id();
        if self.is_closed_without_tracked_session(provider_session_id, &closed, &tracked) {
            return Ok(());
        }
        let projection = self
            .refresh_projection(provider_session_id, directory)
            .await?;
        if announce_discovery {
            let _ = self.events.send(ProviderEvent::ThreadDiscovered {
                provider_session_id: provider_session_id.to_string(),
                cwd: projection.cwd.clone(),
                name: (!projection.title.trim().is_empty()).then(|| projection.title.clone()),
                model_selection: projection.model_selection.clone(),
                reasoning_effort: projection.reasoning_effort.clone(),
                status: projection.lifecycle.clone(),
                phase: Some(projection.phase.clone()),
                active_turn_id: projection.active_turn_id.clone(),
                parent_provider_session_id: projection.parent_provider_session_id.clone(),
            });
        }
        self.emit_history_snapshot(provider_session_id, &projection);
        if projection.parent_provider_session_id.is_none() {
            if let Some(prompt) = projection.timeline.iter().find_map(|item| match item {
                AiSessionTimelineItem::UserMessage { text, .. } if !text.trim().is_empty() => {
                    Some(text.trim().to_string())
                }
                _ => None,
            }) {
                self.maybe_generate_title(
                    provider_session_id,
                    directory,
                    &prompt,
                    &projection.title,
                );
            }
        }
        Ok(())
    }

    async fn refresh_projection(
        &self,
        provider_session_id: &str,
        directory: &str,
    ) -> Result<OpenCodeProjection, ProviderError> {
        let (session, statuses, messages, permissions) = tokio::try_join!(
            self.client.get_session(provider_session_id, directory),
            self.client.status(directory),
            self.client.messages(provider_session_id, directory),
            self.client.permissions(directory),
        )?;
        let session_directory = session
            .get("directory")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty())
            .unwrap_or(directory);
        self.directories
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(
                provider_session_id.to_string(),
                session_directory.to_string(),
            );
        let status = statuses
            .get(provider_session_id)
            .cloned()
            .unwrap_or_else(|| json!({ "type": "idle" }));
        let pending = self
            .pending_settings
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(provider_session_id)
            .cloned();
        let (retry_activities, terminal_error) = {
            let aux = self
                .aux
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            (
                aux.retry_activities
                    .get(provider_session_id)
                    .cloned()
                    .unwrap_or_default(),
                aux.terminal_errors.get(provider_session_id).cloned(),
            )
        };
        let projector = self
            .model_selection_projector
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let attachment_resolver = self
            .conversation_attachment_resolver
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let resolve_attachments = |message_id: &str| {
            attachment_resolver
                .as_ref()
                .map(|resolve| resolve(provider_session_id, message_id))
                .unwrap_or_default()
        };
        let mut projection = project_session(OpenCodeProjectionInput {
            session: &session,
            status: &status,
            messages: &messages,
            permissions: &permissions,
            retry_activities: &retry_activities,
            terminal_error: terminal_error.as_deref(),
            model_selection_projector: projector.as_deref(),
            conversation_attachment_resolver: Some(&resolve_attachments),
        });
        if let Some(pending) = pending {
            let observed = projection.model_selection.as_ref();
            let same_selection = observed.is_some_and(|observed| {
                pending
                    .model_selection
                    .as_ref()
                    .is_some_and(|selection| same_model_selection(observed, selection))
            });
            if same_selection && projection.reasoning_effort == pending.reasoning_effort {
                self.pending_settings
                    .write()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .remove(provider_session_id);
            } else {
                projection.model_selection = pending.model_selection;
                if pending.reasoning_effort.is_some() {
                    projection.reasoning_effort = pending.reasoning_effort;
                }
            }
        }
        let mut projections = self
            .projections
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(previous) = projections.get(provider_session_id) {
            reconcile_reasoning(&mut projection, previous);
        }
        projections.insert(provider_session_id.to_string(), projection.clone());
        Ok(projection)
    }

    fn projection_for_provider(&self, provider_session_id: &str) -> Option<OpenCodeProjection> {
        self.projections
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(provider_session_id)
            .cloned()
    }

    fn emit_history_snapshot(&self, provider_session_id: &str, projection: &OpenCodeProjection) {
        let _ = self.events.send(ProviderEvent::AdapterSnapshot {
            provider_session_id: provider_session_id.to_string(),
            snapshot: Box::new(Self::projection_snapshot(projection)),
        });
    }

    fn projection_snapshot(
        projection: &OpenCodeProjection,
    ) -> crate::provider_snapshot::ProviderSessionSnapshot {
        let turns = projection
            .turns
            .iter()
            .rev()
            .take(50)
            .rev()
            .cloned()
            .collect::<Vec<_>>();
        let user_prompt = projection
            .turns
            .last()
            .and_then(|turn| turn.get("userPrompt"))
            .and_then(Value::as_str)
            .map(ToString::to_string);
        crate::provider_snapshot::ProviderSessionSnapshot {
            cwd: projection.cwd.clone(),
            title: projection.title.clone(),
            model_selection: projection.model_selection.clone(),
            reasoning_effort: projection.reasoning_effort.clone(),
            status: projection.lifecycle.clone(),
            phase: projection.phase.clone(),
            turns,
            active_turn_id: projection.active_turn_id.clone(),
            user_prompt,
            last_message: projection.last_message.clone(),
            last_message_item_id: projection.last_message_item_id.clone(),
            summary: projection.summary.clone(),
            error: projection.error.clone(),
            current_tool: projection.current_tool.clone(),
            tool_calls_since_last_message: projection.active_tool_count,
            sub_agents: None,
            merge_existing_sub_agents: false,
        }
    }

    fn publish_projection_snapshot(&self, provider_session_id: &str, status: &str, phase: &str) {
        let Some(mut projection) = self.projection_for_provider(provider_session_id) else {
            return;
        };
        projection.lifecycle = status.to_string();
        projection.phase = phase.to_string();
        self.emit_history_snapshot(provider_session_id, &projection);
    }

    fn arm_title_generation(&self, provider_session_id: &str) {
        let mut aux = self
            .aux
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if aux.attempted_title_sessions.contains(provider_session_id) {
            return;
        }
        aux.armed_title_sessions
            .insert(provider_session_id.to_string());
        aux.title_generations
            .entry(provider_session_id.to_string())
            .or_insert(0);
    }

    fn cancel_title_generation(&self, provider_session_id: &str) {
        let mut aux = self
            .aux
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        aux.armed_title_sessions.remove(provider_session_id);
        aux.attempted_title_sessions
            .insert(provider_session_id.to_string());
        *aux.title_generations
            .entry(provider_session_id.to_string())
            .or_insert(0) += 1;
    }

    fn maybe_generate_title(
        &self,
        provider_session_id: &str,
        directory: &str,
        user_prompt: &str,
        current_title: &str,
    ) {
        let (generation, prompt) = {
            let mut aux = self
                .aux
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if !aux.armed_title_sessions.remove(provider_session_id)
                || aux.attempted_title_sessions.contains(provider_session_id)
            {
                return;
            }
            aux.attempted_title_sessions
                .insert(provider_session_id.to_string());
            (
                *aux.title_generations.get(provider_session_id).unwrap_or(&0),
                ai_session_title_prompt(user_prompt),
            )
        };
        if !is_default_opencode_session_title(current_title) {
            return;
        }
        let Some(generator) = self
            .title_generator
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
        else {
            return;
        };
        let Some(projection) = self.projection_for_provider(provider_session_id) else {
            return;
        };
        let Some(model_selection) = projection
            .model_selection
            .as_ref()
            .and_then(AiSessionModelSelection::entity_selection)
            .cloned()
        else {
            tracing::debug!(
                provider_session_id,
                "OpenCode title generation skipped because no model is resolved"
            );
            return;
        };
        let Some(provider) = self
            .self_ref
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .upgrade()
        else {
            return;
        };
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let directory = directory.to_string();
        let provider_session_id = provider_session_id.to_string();
        runtime.spawn(async move {
            let result = provider
                .generate_title(
                    &provider_session_id,
                    &directory,
                    generation,
                    prompt,
                    model_selection,
                    projection.reasoning_effort,
                    generator,
                )
                .await;
            if let Err(error) = result {
                tracing::debug!(
                    provider_session_id = %provider_session_id,
                    %error,
                    "OpenCode title generation failed"
                );
            }
        });
    }

    #[allow(clippy::too_many_arguments)]
    async fn generate_title(
        &self,
        provider_session_id: &str,
        directory: &str,
        generation: u64,
        prompt: String,
        model_selection: crate::AiSessionEntityModelSelection,
        reasoning_effort: Option<String>,
        generator: Arc<dyn AiSessionTitleGenerator>,
    ) -> Result<(), ProviderError> {
        let current = self
            .client
            .get_session(provider_session_id, directory)
            .await?;
        if current.get("parentID").and_then(Value::as_str).is_some()
            || current
                .get("title")
                .and_then(Value::as_str)
                .is_some_and(|title| !is_default_opencode_session_title(title))
        {
            return Ok(());
        }
        let response = generator
            .generate_title(AiSessionTitleInput {
                prompt,
                output_schema: ai_session_title_output_schema(),
                model_selection,
                reasoning_effort,
            })
            .await?;
        let Some(title) = parse_ai_session_title(&response) else {
            return Err(ProviderError::bad_gateway(
                "OPENCODE_SESSION_TITLE_INVALID",
                "OpenCode title model returned an invalid structured title.",
            ));
        };
        if !self.is_title_generation_current(provider_session_id, generation) {
            return Ok(());
        }
        let latest = self
            .client
            .get_session(provider_session_id, directory)
            .await?;
        if !self.is_title_generation_current(provider_session_id, generation)
            || latest
                .get("title")
                .and_then(Value::as_str)
                .is_none_or(|title| !is_default_opencode_session_title(title))
        {
            return Ok(());
        }
        self.client
            .rename_session(provider_session_id, directory, &title)
            .await?;
        self.reconcile_and_emit(provider_session_id, directory)
            .await
    }

    fn is_title_generation_current(&self, provider_session_id: &str, generation: u64) -> bool {
        if self.closed.load(Ordering::SeqCst) {
            return false;
        }
        let aux = self
            .aux
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        aux.title_generations.get(provider_session_id) == Some(&generation)
            && self
                .projections
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .contains_key(provider_session_id)
    }

    fn record_retry_activity(&self, provider_session_id: &str, turn_id: &str, message: &str) {
        let mut aux = self
            .aux
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let activities = aux
            .retry_activities
            .entry(provider_session_id.to_string())
            .or_default();
        if let Some(activity) = activities
            .iter_mut()
            .find(|activity| activity.turn_id == turn_id)
        {
            activity.message = message.to_string();
            activity.completed = false;
        } else {
            activities.push(RetryActivity {
                turn_id: turn_id.to_string(),
                message: message.to_string(),
                completed: false,
            });
        }
        if activities.len() > 32 {
            activities.remove(0);
        }
    }

    fn complete_retry_activity(&self, provider_session_id: &str) -> Option<AiSessionTimelineItem> {
        let mut aux = self
            .aux
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let activities = aux.retry_activities.get_mut(provider_session_id)?;
        let retry = activities
            .iter_mut()
            .rev()
            .find(|activity| !activity.completed)?;
        retry.completed = true;
        Some(retry_activity(&retry.turn_id, &retry.message, true))
    }

    async fn resolve_directory(&self, provider_session_id: &str) -> Result<String, ProviderError> {
        if let Some(directory) = self
            .directories
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(provider_session_id)
            .cloned()
        {
            return Ok(directory);
        }
        if let Some(directory) = self
            .tracked_sessions_by_id()
            .get(provider_session_id)
            .map(|session| session.cwd.clone())
        {
            self.directories
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .insert(provider_session_id.to_string(), directory.clone());
            return Ok(directory);
        }
        let mut cursor = None;
        loop {
            let (sessions, next) = self.client.list_global_sessions(cursor.as_deref()).await?;
            if let Some(session) = sessions.into_iter().find(|session| {
                session.get("id").and_then(Value::as_str) == Some(provider_session_id)
            }) {
                if let Some(directory) = session.get("directory").and_then(Value::as_str) {
                    self.directories
                        .write()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .insert(provider_session_id.to_string(), directory.to_string());
                    return Ok(directory.to_string());
                }
            }
            cursor = next;
            if cursor.is_none() {
                break;
            }
        }
        Err(ProviderError::new(
            "AI_SESSION_NOT_FOUND",
            format!("OpenCode session {provider_session_id} was not found."),
            404,
        ))
    }

    fn resolve_selection(
        &self,
        selection: &AiSessionModelSelection,
    ) -> Option<AiSessionModelSelection> {
        selection.entity_selection()?;
        match self
            .model_selection_resolver
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
        {
            Some(resolver) => resolver
                .resolve(
                    "opencode",
                    Some(selection),
                    AiSessionModelSelectionIntent::Target,
                )
                .ok()
                .flatten(),
            None => Some(selection.clone()),
        }
    }

    fn model_ref(
        &self,
        selection: &AiSessionModelSelection,
        effort: Option<&str>,
    ) -> Option<OpenCodeModelRef> {
        let selection = self.resolve_selection(selection)?;
        let entity = selection.entity_selection()?;
        Some(OpenCodeModelRef {
            provider_id: opencode_provider_id(entity),
            model_id: selection.upstream_name().to_string(),
            variant: effort.map(ToString::to_string),
        })
    }

    async fn mention_catalog(
        &self,
        session: &AiSession,
    ) -> Result<AiSessionMentionCatalog, ProviderError> {
        let cwd = session.cwd.clone().ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_CWD_NOT_FOUND",
                "AI session has no accessible working directory.",
                409,
            )
        })?;
        let mut diagnostics = Vec::new();
        let values = match self.client.skills(&cwd).await {
            Ok(values) => values,
            Err(error) => {
                diagnostics.push(controlled_instance_protocol::AiSessionMentionDiagnostic {
                    category: AiSessionMentionDiagnosticCategory::Skills,
                    code: "CATALOG_QUERY_FAILED".to_string(),
                    message: error.message.chars().take(2000).collect(),
                });
                Vec::new()
            }
        };
        Ok(AiSessionMentionCatalog {
            session_id: session.id.clone(),
            provider_session_id: session
                .provider_session_id
                .clone()
                .unwrap_or_else(|| session.id.clone()),
            cwd,
            candidates: normalize_opencode_skill_candidates(&values),
            diagnostics,
        })
    }

    async fn prompt_parts(
        &self,
        session: &AiSession,
        input: &ProviderMessage,
        references: &ResolvedReferences,
    ) -> Result<Vec<Value>, ProviderError> {
        let cwd = session.cwd.as_deref().map(PathBuf::from).ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_SEND_INVALID",
                "OpenCode session cwd is missing.",
                409,
            )
        })?;
        let mut parts = vec![];
        let mut path_references = Vec::<(AiSessionAttachmentKind, PathBuf)>::new();
        for attachment in &input.attachments {
            let mime = attachment.meta.mime.as_str();
            if !(mime.starts_with("audio/")
                || mime.starts_with("image/")
                || mime.starts_with("text/")
                || mime == "application/pdf")
            {
                let path = attachment
                    .runtime_path
                    .clone()
                    .unwrap_or_else(|| attachment.path.clone());
                path_references.push((attachment.meta.kind, path));
                continue;
            }
            let url = match attachment.source {
                ProviderAttachmentSource::Inline => {
                    let data = std::fs::read(&attachment.path).map_err(|_| {
                        ProviderError::new(
                            "AI_SESSION_ATTACHMENT_CONTENT_MISSING",
                            "Inline attachment content is unavailable.",
                            400,
                        )
                    })?;
                    format!("data:{mime};base64,{}", STANDARD.encode(data))
                }
                ProviderAttachmentSource::Retained => {
                    let url = Url::from_file_path(&attachment.path).map_err(|_| {
                        ProviderError::new(
                            "AI_SESSION_ATTACHMENT_PATH_INVALID",
                            "OpenCode attachment path is invalid.",
                            400,
                        )
                    })?;
                    url.to_string()
                }
                ProviderAttachmentSource::RuntimePath => {
                    let source_path = attachment.runtime_path.as_ref().ok_or_else(|| {
                        ProviderError::new(
                            "AI_SESSION_ATTACHMENT_PATH_INVALID",
                            "OpenCode runtime-path attachments must be absolute.",
                            400,
                        )
                    })?;
                    if !source_path.is_absolute() {
                        return Err(ProviderError::new(
                            "AI_SESSION_ATTACHMENT_PATH_INVALID",
                            "OpenCode runtime-path attachments must be absolute.",
                            400,
                        ));
                    }
                    let path = source_path.canonicalize().map_err(|_| {
                        ProviderError::new(
                            "AI_SESSION_ATTACHMENT_PATH_INVALID",
                            "OpenCode attachment path is unavailable.",
                            400,
                        )
                    })?;
                    if !within_roots(&path.display().to_string(), std::slice::from_ref(&cwd)) {
                        return Err(ProviderError::new(
                            "AI_SESSION_ATTACHMENT_PATH_INVALID",
                            "OpenCode runtime-path attachments must remain inside the session workspace.",
                            400,
                        ));
                    }
                    Url::from_file_path(&path)
                        .map_err(|_| {
                            ProviderError::new(
                                "AI_SESSION_ATTACHMENT_PATH_INVALID",
                                "OpenCode attachment path is invalid.",
                                400,
                            )
                        })?
                        .to_string()
                }
            };
            parts.push(json!({
                "type": "file",
                "mime": mime,
                "filename": attachment.meta.name,
                "url": url
            }));
        }
        let image_count = path_references
            .iter()
            .filter(|(kind, _)| *kind == AiSessionAttachmentKind::Image)
            .count();
        let file_count = path_references.len() - image_count;
        let mut image_index = 0;
        let mut file_index = 0;
        let lines = path_references
            .into_iter()
            .map(|(kind, path)| {
                let (label, count, index) = match kind {
                    AiSessionAttachmentKind::Image => {
                        image_index += 1;
                        ("图片", image_count, image_index)
                    }
                    AiSessionAttachmentKind::File => {
                        file_index += 1;
                        ("文件", file_count, file_index)
                    }
                };
                format!(
                    "{label}{}路径：{}",
                    if count > 1 {
                        index.to_string()
                    } else {
                        String::new()
                    },
                    path.display()
                )
            })
            .collect::<Vec<_>>();
        let referenced_message = append_reference_paths(&input.message, &references.workspace);
        let text = [referenced_message, lines.join("\n")]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("\n\n");
        if !text.trim().is_empty() {
            parts.insert(0, json!({ "type": "text", "text": text }));
        }
        Ok(parts)
    }

    fn append_opencode_skill_instructions(
        mut parts: Vec<Value>,
        catalog: &AiSessionMentionCatalog,
        references: &ResolvedReferences,
    ) -> Vec<Value> {
        let candidates = catalog
            .candidates
            .iter()
            .filter(|candidate| candidate.kind == AiSessionMentionKind::Skill)
            .map(|candidate| (candidate.path.as_str(), candidate))
            .collect::<HashMap<_, _>>();
        let instructions = references
            .all
            .iter()
            .filter(|reference| reference.kind == "skill")
            .filter_map(|reference| candidates.get(reference.path.as_str()))
            .filter_map(|candidate| {
                let content = std::fs::read_to_string(&candidate.path).ok()?;
                let content = content.trim();
                if content.is_empty() {
                    return None;
                }
                let base = Path::new(&candidate.path)
                    .parent()
                    .map(|path| path.display().to_string())
                    .unwrap_or_default();
                Some(format!(
                    "<skill_content name=\"{}\">\n{}\n\nBase directory for this skill: {}\nRelative paths in this skill are relative to this base directory.\n</skill_content>",
                    candidate.name, content, base
                ))
            })
            .collect::<Vec<_>>();
        if instructions.is_empty() {
            return parts;
        }
        let skill_text = instructions.join("\n\n");
        if let Some(part) = parts
            .iter_mut()
            .find(|part| part.get("type").and_then(Value::as_str) == Some("text"))
        {
            let text = part
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            part["text"] = json!(format!("{skill_text}\n\n{text}"));
        } else {
            parts.insert(0, json!({ "type": "text", "text": skill_text }));
        }
        parts
    }

    async fn submit_message(
        &self,
        session: &AiSession,
        input: ProviderMessage,
    ) -> Result<String, ProviderError> {
        let provider_session_id = session.provider_session_id.as_deref().ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_SEND_INVALID",
                "OpenCode session identity is missing.",
                409,
            )
        })?;
        let directory = session.cwd.clone().ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_SEND_INVALID",
                "OpenCode session cwd is missing.",
                409,
            )
        })?;
        let message_id = input.message_id.clone().ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_SEND_INVALID",
                "OpenCode message identity is required.",
                409,
            )
        })?;
        let references = resolve_references(session, &input.references, true)?;
        if references
            .all
            .iter()
            .any(|reference| matches!(reference.kind.as_str(), "app" | "plugin"))
        {
            return Err(ProviderError::new(
                "AI_SESSION_REFERENCES_UNSUPPORTED",
                "OpenCode sessions only support skill, file, and directory references.",
                400,
            ));
        }
        let skill_references = references
            .all
            .iter()
            .filter(|reference| reference.kind == "skill")
            .collect::<Vec<_>>();
        let skill_catalog = if skill_references.is_empty() {
            None
        } else {
            Some(self.mention_catalog(session).await?)
        };
        if let Some(catalog) = skill_catalog.as_ref() {
            let available = catalog
                .candidates
                .iter()
                .filter(|candidate| candidate.kind == AiSessionMentionKind::Skill)
                .map(|candidate| candidate.path.as_str())
                .collect::<HashSet<_>>();
            for reference in &skill_references {
                if !available.contains(reference.path.as_str()) {
                    return Err(ProviderError::new(
                        "AI_SESSION_REFERENCE_UNAVAILABLE",
                        format!(
                            "skill reference is not available in the current OpenCode session: {}",
                            reference.name
                        ),
                        409,
                    ));
                }
            }
        }
        let skill_names = skill_catalog
            .as_ref()
            .map(|catalog| skill_invocation_names(catalog, &references.all))
            .unwrap_or_default();
        let mut parts = self.prompt_parts(session, &input, &references).await?;
        if input.permission_mode.is_some() || input.story_agent_tools.is_some() {
            let current = self
                .client
                .get_session(provider_session_id, &directory)
                .await?;
            let current_permission = current
                .get("permission")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if let Some(rules) = permission_rules(
                input.permission_mode,
                input.story_agent_tools.as_deref(),
                &current_permission,
            ) {
                self.client
                    .update_session(
                        provider_session_id,
                        &directory,
                        json!({ "permission": rules }),
                    )
                    .await?;
            }
        }
        let selection = session
            .model_selection
            .clone()
            .and_then(|value| serde_json::from_value::<AiSessionModelSelection>(value).ok());
        let effort = session.reasoning_effort.as_deref();
        let model = selection
            .as_ref()
            .and_then(|selection| self.model_ref(selection, effort));
        let story_instruction = self
            .story_instructions
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(provider_session_id)
            .cloned();
        let system = if self.brief_tool_updates.load(Ordering::Relaxed) {
            Some(match story_instruction {
                Some(story) => format!("{story}\n\n{BRIEF_TOOL_UPDATES}"),
                None => BRIEF_TOOL_UPDATES.to_string(),
            })
        } else {
            story_instruction
        };
        if skill_names.len() == 1 && system.is_none() {
            let text = parts
                .iter()
                .find(|part| part.get("type").and_then(Value::as_str) == Some("text"))
                .and_then(|part| part.get("text"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let file_parts = parts
                .into_iter()
                .filter(|part| part.get("type").and_then(Value::as_str) == Some("file"))
                .collect::<Vec<_>>();
            self.client
                .command(
                    provider_session_id,
                    &directory,
                    &message_id,
                    &skill_names[0],
                    &text,
                    file_parts,
                    model.as_ref(),
                )
                .await?;
        } else {
            if let Some(catalog) = skill_catalog.as_ref() {
                if !skill_names.is_empty() {
                    parts = Self::append_opencode_skill_instructions(parts, catalog, &references);
                }
            }
            self.client
                .prompt_async(
                    provider_session_id,
                    &directory,
                    &message_id,
                    parts,
                    model.as_ref(),
                    system.as_deref(),
                )
                .await?;
        }
        let _ = self
            .reconcile_tx
            .send((provider_session_id.to_string(), directory.to_string()));
        Ok(message_id)
    }
}

#[async_trait]
impl AiSessionControlProvider for OpenCodeSessionProvider {
    fn agent(&self) -> &str {
        "opencode"
    }

    fn acknowledgement_source(&self) -> &'static str {
        "realtime"
    }

    fn capability(&self) -> AiSessionProviderCapability {
        AiSessionProviderCapability {
            agent: "opencode".to_string(),
            actions: AiSessionProviderActions {
                create: true,
                send: true,
                queue: true,
                steer: true,
                interrupt: true,
                archive: true,
                history_resume: None,
                delete: true,
                fork: true,
                rename: true,
                approval_decisions: vec!["allow".to_string(), "deny".to_string()],
                side_chat: None,
            },
            permission_modes: vec![
                "ask".to_string(),
                "auto-review".to_string(),
                "full-access".to_string(),
            ],
            timeline: AiSessionProviderTimelineCapabilities {
                session_read: true,
                turn_read: true,
                live_items: true,
            },
            model_selection: Some(AiSessionModelSelectionCapabilities {
                select_model_at_create: true,
                select_provider_at_create: true,
                select_model_at_resume: false,
                select_provider_at_resume: false,
                switch_model_within_provider: true,
                switch_provider_during_session: true,
                stable_identity: true,
                builtin_providers: Vec::new(),
            }),
            reasoning_effort: Some(AiSessionReasoningEffortCapabilities {
                select_at_create: true,
                update_during_session: true,
            }),
            hierarchy: Some(AiSessionHierarchyCapabilities {
                subagents: true,
                next_input_suggestion: true,
                resource_mentions: true,
                browser_target_mentions: true,
            }),
            mentions: Some(AiSessionMentionCapabilities::workspace_and_skills()),
            subscription: None,
        }
    }

    async fn mention_catalog(
        &self,
        session: &AiSession,
    ) -> Result<AiSessionMentionCatalog, ProviderError> {
        OpenCodeSessionProvider::mention_catalog(self, session).await
    }

    fn close_detaches_provider_session(&self) -> bool {
        true
    }

    fn subscribe_events(&self) -> Option<broadcast::Receiver<ProviderEvent>> {
        Some(self.events.subscribe())
    }

    async fn create_session(
        &self,
        input: ProviderCreateInput,
    ) -> Result<ProviderCreateResult, ProviderError> {
        self.ensure_ready().await?;
        let model = input
            .model_selection
            .as_ref()
            .and_then(|selection| self.model_ref(selection, input.reasoning_effort.as_deref()));
        if input.model_selection.is_some() && model.is_none() {
            return Err(ProviderError::new(
                "AI_SESSION_MODEL_SELECTION_INVALID",
                "OpenCode model selection is unavailable.",
                409,
            ));
        }
        let permission = permission_rules(
            input.permission_mode,
            input.story_agent_tools.as_deref(),
            &[],
        );
        let created = self
            .client
            .create_session(&input.cwd.display().to_string(), model.as_ref(), permission)
            .await?;
        let provider_session_id = created
            .get("id")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| {
                ProviderError::bad_gateway(
                    "OPENCODE_CREATE_INVALID_RESPONSE",
                    "OpenCode returned no session identity.",
                )
            })?
            .to_string();
        if let Some(instruction) = input
            .appended_prompt
            .as_deref()
            .filter(|value| !value.is_empty())
        {
            self.story_instructions
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .insert(provider_session_id.clone(), instruction.to_string());
            self.persist_story_instructions();
        }
        let directory = created
            .get("directory")
            .and_then(Value::as_str)
            .unwrap_or_else(|| input.cwd.to_str().unwrap_or_default())
            .to_string();
        self.arm_title_generation(&provider_session_id);
        let _ = self
            .reconcile_and_emit_existing(&provider_session_id, &directory)
            .await;
        Ok(ProviderCreateResult {
            provider_session_id,
            cwd: PathBuf::from(directory),
            model_selection: input.model_selection,
            reasoning_effort: input.reasoning_effort,
        })
    }

    async fn read_session(
        &self,
        provider_session_id: &str,
    ) -> Result<Option<crate::ProviderSessionSnapshot>, ProviderError> {
        self.ensure_ready().await?;
        let directory = self.resolve_directory(provider_session_id).await?;
        let projection = self
            .refresh_projection(provider_session_id, &directory)
            .await?;
        self.publish_projection_snapshot(
            provider_session_id,
            &projection.lifecycle,
            &projection.phase,
        );
        Ok(Some(Self::projection_snapshot(&projection)))
    }

    async fn start_message(
        &self,
        session: &AiSession,
        input: ProviderMessage,
    ) -> Result<ProviderAction, ProviderError> {
        let message_id = self.submit_message(session, input).await?;
        Ok(ProviderAction {
            action: "send".to_string(),
            turn_id: Some(message_id.clone()),
            provider_turn_id: Some(message_id),
            decision: None,
            queue_id: None,
            completion_text: None,
        })
    }

    async fn steer_message(
        &self,
        session: &AiSession,
        input: ProviderMessage,
    ) -> Result<ProviderAction, ProviderError> {
        self.submit_message(session, input).await?;
        Ok(ProviderAction {
            action: "steer".to_string(),
            turn_id: session.active_turn_id.clone(),
            provider_turn_id: session.active_turn_id.clone(),
            decision: None,
            queue_id: None,
            completion_text: None,
        })
    }

    async fn interrupt(&self, session: &AiSession) -> Result<ProviderAction, ProviderError> {
        let provider_session_id = session.provider_session_id.as_deref().ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_NOT_FOUND",
                "OpenCode session identity is missing.",
                404,
            )
        })?;
        let directory = self.resolve_directory(provider_session_id).await?;
        self.client.abort(provider_session_id, &directory).await?;
        if let Some(turn_id) = session.active_turn_id.clone() {
            let _ = self.events.send(ProviderEvent::TurnCompleted {
                provider_session_id: provider_session_id.to_string(),
                turn_id: Some(turn_id),
                status: Some("interrupted".to_string()),
                error: None,
                completed_at: Some(now_iso()),
            });
        }
        let _ = self
            .reconcile_tx
            .send((provider_session_id.to_string(), directory));
        Ok(ProviderAction {
            turn_id: session.active_turn_id.clone(),
            provider_turn_id: session.active_turn_id.clone(),
            ..ProviderAction::simple("interrupt")
        })
    }

    async fn resolve_approval(
        &self,
        session: &AiSession,
        decision: &str,
        observe: &crate::provider::ProviderApprovalObserver<'_>,
    ) -> Result<ProviderAction, ProviderError> {
        if decision == "skip" {
            return Err(ProviderError::new(
                "AI_SESSION_APPROVAL_UNSUPPORTED",
                "OpenCode has no equivalent for skipping a permission request.",
                409,
            ));
        }
        let provider_session_id = session.provider_session_id.as_deref().ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_NOT_FOUND",
                "OpenCode session identity is missing.",
                404,
            )
        })?;
        let directory = self.resolve_directory(provider_session_id).await?;
        let projection = self
            .refresh_projection(provider_session_id, &directory)
            .await?;
        observe(crate::provider::ProviderApprovalUpdate::Snapshot(Box::new(
            Self::projection_snapshot(&projection),
        )))
        .await?;
        let permission_id = projection.pending_permission_id.ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_APPROVAL_NOT_FOUND",
                "No pending OpenCode permission request was found.",
                404,
            )
        })?;
        self.client
            .reply_permission(
                &permission_id,
                &directory,
                if decision == "allow" {
                    "once"
                } else {
                    "reject"
                },
            )
            .await?;
        let projection = self
            .refresh_projection(provider_session_id, &directory)
            .await?;
        observe(crate::provider::ProviderApprovalUpdate::Snapshot(Box::new(
            Self::projection_snapshot(&projection),
        )))
        .await?;
        Ok(ProviderAction {
            action: "approval".to_string(),
            turn_id: None,
            provider_turn_id: None,
            decision: Some(decision.to_string()),
            queue_id: None,
            completion_text: None,
        })
    }

    async fn rename_session(&self, session: &AiSession, title: &str) -> Result<(), ProviderError> {
        let provider_session_id = session.provider_session_id.as_deref().ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_RENAME_UNSUPPORTED",
                "OpenCode session identity is incomplete.",
                409,
            )
        })?;
        self.cancel_title_generation(provider_session_id);
        let directory = self.resolve_directory(provider_session_id).await?;
        let _ = self
            .client
            .rename_session(provider_session_id, &directory, title)
            .await?;
        let _ = self
            .reconcile_and_emit(provider_session_id, &directory)
            .await;
        let actual = self
            .projections
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(provider_session_id)
            .map(|projection| projection.title.clone());
        if actual.as_deref() != Some(title) {
            return Err(ProviderError::bad_gateway(
                "AI_SESSION_RENAME_NOT_CONFIRMED",
                "OpenCode did not confirm the requested session title.",
            ));
        }
        Ok(())
    }

    async fn resume_session(
        &self,
        session: &AiSession,
    ) -> Result<ProviderResumeResult, ProviderError> {
        self.resume_session_with_story_tools(session, None).await
    }

    async fn resume_session_with_story_tools(
        &self,
        session: &AiSession,
        story_agent_tools: Option<Vec<String>>,
    ) -> Result<ProviderResumeResult, ProviderError> {
        let provider_session_id = session.provider_session_id.as_deref().ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_RESUME_UNAVAILABLE",
                "OpenCode session has no provider identity.",
                409,
            )
        })?;
        self.ensure_ready().await?;
        let directory = self.resolve_directory(provider_session_id).await?;
        let current = self
            .client
            .get_session(provider_session_id, &directory)
            .await?;
        if session_archived(&current) {
            return Err(ProviderError::new(
                "AI_SESSION_RESUME_UNAVAILABLE",
                "OpenCode cannot restore an archived session.",
                409,
            ));
        }
        if let Some(tools) = story_agent_tools.as_deref() {
            let current_permission = current
                .get("permission")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if let Some(rules) = permission_rules(None, Some(tools), &current_permission) {
                self.client
                    .update_session(
                        provider_session_id,
                        &directory,
                        json!({ "permission": rules }),
                    )
                    .await?;
            }
        }
        let projection = self
            .refresh_projection(provider_session_id, &directory)
            .await?;
        if projection.parent_provider_session_id.is_none()
            && is_default_opencode_session_title(&projection.title)
        {
            // Node only arms title generation on resume; it must not mutate an
            // existing session title before the next user message.
            self.arm_title_generation(provider_session_id);
        }
        Ok(ProviderResumeResult {
            model_selection: projection.model_selection,
            reasoning_effort: projection.reasoning_effort,
        })
    }

    async fn fork_session(
        &self,
        source: &AiSession,
        input: ProviderForkInput,
    ) -> Result<ProviderCreateResult, ProviderError> {
        let provider_session_id = source.provider_session_id.as_deref().ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_FORK_UNSUPPORTED",
                "OpenCode session has no provider identity.",
                409,
            )
        })?;
        let directory = match input.cwd.as_ref() {
            Some(path) => path.display().to_string(),
            None => match source.cwd.clone() {
                Some(path) => path,
                None => self.resolve_directory(provider_session_id).await?,
            },
        };
        // A managed-worktree Fork changes the target directory, but the source
        // transcript and provider permission configuration still live under the
        // source session directory.
        let source_directory = source.cwd.clone().unwrap_or_else(|| directory.clone());
        let messages = self
            .client
            .messages(provider_session_id, &source_directory)
            .await?;
        let message_id = match input.through_turn_id.as_deref() {
            Some(turn_id) => next_user_message_id(&messages, turn_id).ok_or_else(|| {
                ProviderError::new(
                    "AI_SESSION_FORK_TURN_NOT_FOUND",
                    "OpenCode Fork boundary was not found.",
                    404,
                )
            })?,
            None => None,
        };
        let forked = self
            .client
            .fork_session(provider_session_id, &directory, message_id.as_deref())
            .await?;
        let forked_id = forked
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                ProviderError::bad_gateway(
                    "OPENCODE_FORK_INVALID_RESPONSE",
                    "OpenCode returned no Fork session identity.",
                )
            })?
            .to_string();
        let forked_directory = forked
            .get("directory")
            .and_then(Value::as_str)
            .unwrap_or(&directory)
            .to_string();
        if let Some(tools) = input.story_agent_tools.as_deref() {
            let source_session = self
                .client
                .get_session(provider_session_id, &source_directory)
                .await?;
            let current_permission = source_session
                .get("permission")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if let Some(rules) = permission_rules(None, Some(tools), &current_permission) {
                self.client
                    .update_session(
                        &forked_id,
                        &forked_directory,
                        json!({ "permission": rules }),
                    )
                    .await?;
            }
        }
        let inherited_title = source
            .title
            .as_deref()
            .map(str::trim)
            .filter(|title| !title.is_empty());
        if let Some(title) = inherited_title {
            self.client
                .rename_session(&forked_id, &forked_directory, title)
                .await?;
        } else {
            self.arm_title_generation(&forked_id);
        }
        let _ = self
            .reconcile_and_emit_existing(&forked_id, &forked_directory)
            .await;
        Ok(ProviderCreateResult {
            provider_session_id: forked_id,
            cwd: PathBuf::from(forked_directory),
            model_selection: source
                .model_selection
                .clone()
                .and_then(|value| serde_json::from_value(value).ok()),
            reasoning_effort: source.reasoning_effort.clone(),
        })
    }

    async fn update_model_selection(
        &self,
        session: &AiSession,
        selection: &AiSessionModelSelection,
    ) -> Result<Option<AiSessionModelSelection>, ProviderError> {
        if matches!(session.status.as_str(), "running" | "waiting") {
            return Err(ProviderError::conflict(
                "AI_SESSION_MODEL_SELECTION_CONFLICT",
                "Model cannot be changed while a turn is active.",
            ));
        }
        let provider_session_id = session.provider_session_id.as_deref().ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_NOT_FOUND",
                "OpenCode session identity is missing.",
                404,
            )
        })?;
        let selection = self.resolve_selection(selection).ok_or_else(|| {
            ProviderError::conflict(
                "AI_SESSION_MODEL_SELECTION_INVALID",
                "OpenCode model selection is unavailable.",
            )
        })?;
        let mut settings = self
            .pending_settings
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let reasoning_effort = settings
            .get(provider_session_id)
            .and_then(|pending| pending.reasoning_effort.clone())
            .or_else(|| session.reasoning_effort.clone());
        settings.insert(
            provider_session_id.to_string(),
            PendingSettings {
                model_selection: Some(selection.clone()),
                reasoning_effort,
            },
        );
        Ok(Some(selection.clone()))
    }

    async fn update_reasoning_effort(
        &self,
        session: &AiSession,
        reasoning_effort: &str,
    ) -> Result<Option<String>, ProviderError> {
        if matches!(session.status.as_str(), "running" | "waiting") {
            return Err(ProviderError::conflict(
                "AI_SESSION_REASONING_EFFORT_CONFLICT",
                "Reasoning effort cannot be changed while a turn is active.",
            ));
        }
        let provider_session_id = session.provider_session_id.as_deref().ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_NOT_FOUND",
                "OpenCode session identity is missing.",
                404,
            )
        })?;
        let selection = self
            .pending_settings
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(provider_session_id)
            .and_then(|settings| settings.model_selection.clone())
            .or_else(|| {
                session
                    .model_selection
                    .clone()
                    .and_then(|value| serde_json::from_value(value).ok())
            })
            .ok_or_else(|| {
                ProviderError::new(
                    "AI_SESSION_REASONING_EFFORT_UNKNOWN",
                    "The current OpenCode model is unknown.",
                    409,
                )
            })?;
        if !is_reasoning_effort(reasoning_effort)
            || self.model_ref(&selection, Some(reasoning_effort)).is_none()
        {
            return Err(ProviderError::new(
                "AI_SESSION_REASONING_EFFORT_UNSUPPORTED",
                "OpenCode reasoning variant is unavailable.",
                409,
            ));
        }
        self.pending_settings
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .entry(provider_session_id.to_string())
            .or_insert_with(|| PendingSettings {
                model_selection: Some(selection),
                reasoning_effort: None,
            })
            .reasoning_effort = Some(reasoning_effort.to_string());
        Ok(Some(reasoning_effort.to_string()))
    }

    async fn archive_session(&self, provider_session_id: &str) -> Result<(), ProviderError> {
        let directory = self.resolve_directory(provider_session_id).await?;
        self.client
            .archive_session(provider_session_id, &directory)
            .await?;
        self.forget(provider_session_id);
        Ok(())
    }

    async fn delete_session(&self, provider_session_id: &str) -> Result<(), ProviderError> {
        let directory = self.resolve_directory(provider_session_id).await?;
        self.client
            .delete_session(provider_session_id, &directory)
            .await?;
        self.forget(provider_session_id);
        Ok(())
    }

    async fn active_session_exists(
        &self,
        provider_session_id: &str,
    ) -> Result<Option<bool>, ProviderError> {
        self.ensure_ready().await?;
        let directory = self.resolve_directory(provider_session_id).await?;
        match self
            .client
            .get_session(provider_session_id, &directory)
            .await
        {
            Ok(session) => Ok(Some(!session_archived(&session))),
            Err(error) if error.status_code == 404 => Ok(Some(false)),
            Err(error) => Err(error),
        }
    }

    async fn unsubscribe_session(&self, provider_session_id: &str) -> Result<(), ProviderError> {
        self.forget(provider_session_id);
        Ok(())
    }

    async fn timeline(&self, session: &AiSession) -> Result<AiSessionTimeline, ProviderError> {
        let provider_session_id = session.provider_session_id.as_deref().ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_NOT_FOUND",
                "OpenCode session identity is missing.",
                404,
            )
        })?;
        let directory = self.resolve_directory(provider_session_id).await?;
        let projection = self
            .refresh_projection(provider_session_id, &directory)
            .await?;
        Ok(AiSessionTimeline {
            session_id: session.id.clone(),
            provider_session_id: provider_session_id.to_string(),
            items: projection.timeline,
            generated_at: now_iso(),
        })
    }

    async fn turn_timeline(
        &self,
        session: &AiSession,
        turn_id: &str,
    ) -> Result<AiSessionTurnTimeline, ProviderError> {
        let timeline = self.timeline(session).await?;
        Ok(AiSessionTurnTimeline {
            session_id: timeline.session_id,
            turn_id: turn_id.to_string(),
            items: timeline
                .items
                .into_iter()
                .filter(|item| item.turn_id() == turn_id)
                .collect(),
            generated_at: timeline.generated_at,
        })
    }
}

impl OpenCodeSessionProvider {
    fn forget(&self, provider_session_id: &str) {
        self.directories
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(provider_session_id);
        self.projections
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(provider_session_id);
        self.pending_settings
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(provider_session_id);
        let removed_instruction = self
            .story_instructions
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(provider_session_id)
            .is_some();
        if removed_instruction {
            self.persist_story_instructions();
        }
        let mut aux = self
            .aux
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        aux.pending_part_deltas.remove(provider_session_id);
        aux.retry_activities.remove(provider_session_id);
        aux.terminal_errors.remove(provider_session_id);
        aux.armed_title_sessions.remove(provider_session_id);
        aux.attempted_title_sessions.remove(provider_session_id);
        *aux.title_generations
            .entry(provider_session_id.to_string())
            .or_insert(0) += 1;
    }

    fn restore_story_instructions(&self) {
        let Some(path) = self
            .story_instruction_snapshot_path
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
        else {
            return;
        };
        let Ok(raw) = fs::read_to_string(&path) else {
            return;
        };
        let Ok(value) = serde_json::from_str::<Value>(&raw) else {
            tracing::warn!(path = %path.display(), "OpenCode Story instruction snapshot is invalid");
            return;
        };
        if value.get("version").and_then(Value::as_u64) != Some(1) {
            tracing::warn!(path = %path.display(), "OpenCode Story instruction snapshot version is unsupported");
            return;
        }
        let Some(sessions) = value.get("sessions").and_then(Value::as_object) else {
            tracing::warn!(path = %path.display(), "OpenCode Story instruction snapshot has no sessions");
            return;
        };
        let mut instructions = self
            .story_instructions
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for (provider_session_id, instruction) in sessions {
            if let Some(instruction) = instruction.as_str().filter(|value| !value.is_empty()) {
                instructions.insert(provider_session_id.clone(), instruction.to_string());
            }
        }
    }

    fn persist_story_instructions(&self) {
        let Some(path) = self
            .story_instruction_snapshot_path
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
        else {
            return;
        };
        let sessions = self
            .story_instructions
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let result = (|| -> Result<(), std::io::Error> {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)?;
            }
            let temporary_path = path.with_extension(format!("{}.tmp", std::process::id()));
            fs::write(
                &temporary_path,
                serde_json::to_vec_pretty(&json!({ "version": 1, "sessions": sessions }))
                    .map_err(std::io::Error::other)?,
            )?;
            fs::rename(temporary_path, &path)
        })();
        if let Err(error) = result {
            tracing::warn!(path = %path.display(), %error, "OpenCode Story instruction snapshot could not be persisted");
        }
    }
}

struct OpenCodeProjectionInput<'a> {
    session: &'a Value,
    status: &'a Value,
    messages: &'a [Value],
    permissions: &'a [Value],
    retry_activities: &'a [RetryActivity],
    terminal_error: Option<&'a str>,
    model_selection_projector: Option<&'a dyn OpenCodeModelSelectionProjector>,
    conversation_attachment_resolver: Option<&'a MessageAttachmentResolver<'a>>,
}

fn project_session(input: OpenCodeProjectionInput<'_>) -> OpenCodeProjection {
    let OpenCodeProjectionInput {
        session,
        status,
        messages,
        permissions,
        retry_activities,
        terminal_error,
        model_selection_projector,
        conversation_attachment_resolver,
    } = input;
    let session_id = session
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let mut messages = messages.to_vec();
    messages.sort_by(|left, right| {
        message_created(left)
            .partial_cmp(&message_created(right))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let pending_permission = permissions
        .iter()
        .rfind(|permission| {
            permission.get("sessionID").and_then(Value::as_str) == Some(session_id.as_str())
        })
        .cloned();
    let users = messages
        .iter()
        .filter(|message| message_role(message) == Some("user"))
        .collect::<Vec<_>>();
    let last_user_turn_id = users
        .last()
        .and_then(|user| message_id(user))
        .map(ToString::to_string);
    let session_updated_ms = session.pointer("/time/updated").and_then(Value::as_f64);
    let status_type = status.get("type").and_then(Value::as_str).unwrap_or("idle");
    let mut timeline = Vec::new();
    let mut turns = Vec::new();
    let mut part_turns = HashMap::new();
    let mut reasoning_outputs = HashMap::new();
    let mut message_turns = HashMap::new();
    let mut assistant_message_ids = HashSet::new();
    let mut last_turn_id = None;
    let mut last_message = None;
    let mut last_message_item_id = None;
    let latest_assistant_error = messages
        .iter()
        .rev()
        .find(|message| message_role(message) == Some("assistant"))
        .and_then(|message| message.get("info"))
        .and_then(|info| info.get("error"))
        .and_then(opencode_error_text);
    let error = terminal_error
        .map(ToString::to_string)
        .or(latest_assistant_error);
    for user in &users {
        let Some(turn_id) = message_id(user) else {
            continue;
        };
        message_turns.insert(turn_id.to_string(), turn_id.to_string());
        for part in message_parts(user) {
            if let Some(part_id) = part.get("id").and_then(Value::as_str) {
                part_turns.insert(
                    part_id.to_string(),
                    (
                        turn_id.to_string(),
                        turn_id.to_string(),
                        part_type(part).unwrap_or_default().to_string(),
                    ),
                );
            }
        }
        let assistants = messages
            .iter()
            .filter(|message| {
                message_role(message) == Some("assistant")
                    && message
                        .get("info")
                        .and_then(|info| info.get("parentID"))
                        .and_then(Value::as_str)
                        == Some(turn_id)
            })
            .collect::<Vec<_>>();
        let user_parts = message_parts(user);
        let text = user_parts
            .iter()
            .filter(|part| is_visible_text_part(part))
            .filter_map(|part| part.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_string();
        let stored_attachments = conversation_attachment_resolver
            .map(|resolve| resolve(turn_id))
            .unwrap_or_default();
        let attachments = if stored_attachments.is_empty() {
            conversation_attachments(user_parts)
        } else {
            stored_attachments
        };
        timeline.push(AiSessionTimelineItem::UserMessage {
            id: turn_id.to_string(),
            turn_id: turn_id.to_string(),
            text: text.clone(),
            attachments: Some(attachments.clone()),
        });
        for assistant in &assistants {
            let Some(message_id) = message_id(assistant) else {
                continue;
            };
            message_turns.insert(message_id.to_string(), turn_id.to_string());
            assistant_message_ids.insert(message_id.to_string());
            for part in message_parts(assistant) {
                if let Some(part_id) = part.get("id").and_then(Value::as_str) {
                    if part_type(part) == Some("reasoning") {
                        reasoning_outputs
                            .insert(part_id.to_string(), reasoning_output(part.get("text")));
                    }
                    part_turns.insert(
                        part_id.to_string(),
                        (
                            turn_id.to_string(),
                            message_id.to_string(),
                            part_type(part).unwrap_or_default().to_string(),
                        ),
                    );
                }
                if let Some(item) = project_part(part, turn_id) {
                    timeline.push(item);
                }
            }
        }
        let assistant_text_part = assistants
            .iter()
            .rev()
            .flat_map(|assistant| message_parts(assistant).iter().rev())
            .find(|part| is_visible_text_part(part));
        let assistant_text = assistant_text_part
            .and_then(|part| part.get("text").and_then(Value::as_str))
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(ToString::to_string);
        let assistant_text_id = assistant_text_part
            .and_then(|part| part.get("id").and_then(Value::as_str))
            .map(ToString::to_string);
        last_message = assistant_text.clone();
        last_message_item_id = assistant_text_id.clone();
        let turn_error = assistants.iter().find_map(|assistant| {
            assistant
                .pointer("/info/error")
                .and_then(opencode_error_text)
        });
        let completed_ms = assistants
            .iter()
            .filter_map(|assistant| {
                assistant
                    .pointer("/info/time/completed")
                    .and_then(Value::as_f64)
            })
            .next_back();
        let created_ms = user
            .pointer("/info/time/created")
            .and_then(Value::as_f64)
            .unwrap_or_else(|| session_updated_ms.unwrap_or(0.0));
        let is_active = status_type != "idle" && last_user_turn_id.as_deref() == Some(turn_id);
        let is_waiting = pending_permission.is_some() && is_active;
        let turn_status = if turn_error.is_some() {
            "failed"
        } else if is_waiting {
            "waiting"
        } else if is_active {
            "running"
        } else {
            "completed"
        };
        let turn_phase = if is_waiting {
            "approval"
        } else if is_active {
            active_phase(&assistants.into_iter().cloned().collect::<Vec<_>>())
        } else {
            "unknown"
        };
        let updated_ms = completed_ms.or(session_updated_ms).unwrap_or(created_ms);
        let mut turn = json!({
            "id": turn_id,
            "providerTurnId": turn_id,
            "source": "adapter-snapshot",
            "userPrompt": (!text.is_empty()).then_some(text.clone()),
            "userMessages": [{ "id": turn_id, "text": text, "attachments": attachments }],
            "status": turn_status,
            "phase": turn_phase,
            "lastMessage": assistant_text,
            "lastMessageItemId": assistant_text_id,
            "revision": 0,
            "observedAt": session_updated_ms.map(iso_from_millis),
            "startedAt": Some(iso_from_millis(created_ms)),
            "updatedAt": Some(iso_from_millis(updated_ms)),
            "completedAt": (!is_active && completed_ms.is_some()).then(|| iso_from_millis(completed_ms.unwrap_or(updated_ms))),
        });
        // The owner validates optional timestamps when present. An unfinished
        // OpenCode turn has no completedAt; JSON null would discard the turn.
        turn.as_object_mut()
            .expect("projected turn")
            .retain(|_, value| !value.is_null());
        turns.push(turn);
        last_turn_id = Some(turn_id.to_string());
    }
    let mut projected_retries = retry_activities.to_vec();
    if status_type == "retry" {
        if let (Some(turn_id), Some(message)) = (
            last_turn_id.as_deref(),
            status.get("message").and_then(Value::as_str),
        ) {
            if !projected_retries
                .iter()
                .any(|retry| retry.turn_id == turn_id)
            {
                projected_retries.push(RetryActivity {
                    turn_id: turn_id.to_string(),
                    message: message.to_string(),
                    completed: false,
                });
            }
        }
    }
    for retry in &projected_retries {
        timeline.push(retry_activity(
            &retry.turn_id,
            &retry.message,
            retry.completed,
        ));
    }
    let waiting = pending_permission.is_some();
    let lifecycle = if waiting {
        "waiting"
    } else if matches!(status_type, "busy" | "retry") {
        "running"
    } else if error.is_some() {
        "failed"
    } else {
        "idle"
    };
    let phase = if waiting {
        "approval"
    } else if status_type == "retry" {
        "thinking"
    } else if status_type == "busy" {
        active_phase(&messages)
    } else {
        "unknown"
    };
    let actual_model = latest_user_model(&messages).or_else(|| {
        session.get("model").and_then(|model| {
            Some((
                model.get("providerID").and_then(Value::as_str)?.to_string(),
                model.get("id").and_then(Value::as_str)?.to_string(),
                model
                    .get("variant")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
            ))
        })
    });
    let model_selection = actual_model
        .as_ref()
        .and_then(|(provider_id, model_id, _)| {
            model_selection_projector
                .and_then(|projector| projector.project_model_selection(provider_id, model_id))
        });
    let reasoning_effort = actual_model
        .as_ref()
        .and_then(|(_, _, variant)| variant.as_deref())
        .filter(|value| is_reasoning_effort(value))
        .map(ToString::to_string);
    let permission_summary = pending_permission.as_ref().map(permission_summary);
    let current_tool = messages
        .iter()
        .rev()
        .flat_map(|message| message_parts(message).iter().rev())
        .find_map(project_current_tool);
    OpenCodeProjection {
        title: session
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("OpenCode")
            .to_string(),
        cwd: session
            .get("directory")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        lifecycle: lifecycle.to_string(),
        phase: phase.to_string(),
        active_turn_id: (lifecycle == "running" || lifecycle == "waiting")
            .then(|| last_turn_id.clone())
            .flatten(),
        last_message,
        last_message_item_id,
        error,
        summary: permission_summary,
        model_selection,
        reasoning_effort,
        pending_permission_id: pending_permission
            .as_ref()
            .and_then(|permission| permission.get("id"))
            .and_then(Value::as_str)
            .map(ToString::to_string),
        parent_provider_session_id: session
            .get("parentID")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        timeline,
        turns,
        current_tool,
        active_tool_count: messages
            .iter()
            .flat_map(message_parts)
            .filter(|part| project_current_tool(part).is_some())
            .count() as u64,
        part_turns,
        reasoning_outputs,
        message_turns,
        assistant_message_ids,
    }
}

fn reconcile_reasoning(projection: &mut OpenCodeProjection, previous: &OpenCodeProjection) {
    for item in &mut projection.timeline {
        let AiSessionTimelineItem::Activity {
            id,
            activity_kind,
            output,
            output_truncated,
            status: Some(AiSessionTimelineActivityStatus::Running),
            ..
        } = item
        else {
            continue;
        };
        if activity_kind != "reasoning"
            || projection.part_turns.get(id) != previous.part_turns.get(id)
        {
            continue;
        }
        let (Some(current), Some(live)) = (
            projection.reasoning_outputs.get_mut(id),
            previous.reasoning_outputs.get(id),
        ) else {
            continue;
        };
        if let Some((preview, truncated)) = live.preview_ahead_of(current) {
            *current = live.clone();
            *output = Some(preview);
            *output_truncated = truncated;
        }
    }
}

fn reasoning_output(text: Option<&Value>) -> crate::timeline::ActivityOutputStream {
    crate::timeline::ActivityOutputStream::new(text.and_then(Value::as_str).unwrap_or_default())
}

fn project_part(part: &Value, turn_id: &str) -> Option<AiSessionTimelineItem> {
    let id = part.get("id").and_then(Value::as_str)?.to_string();
    match part_type(part)? {
        "text" => {
            let text = part.get("text").and_then(Value::as_str)?.trim();
            (!text.is_empty()).then(|| AiSessionTimelineItem::AiMessage {
                id,
                turn_id: turn_id.to_string(),
                text: text.to_string(),
            })
        }
        "reasoning" => Some(activity(
            id,
            turn_id,
            "reasoning",
            "Reasoning",
            Some(
                if part.pointer("/time/end").and_then(Value::as_f64).is_some() {
                    AiSessionTimelineActivityStatus::Completed
                } else {
                    AiSessionTimelineActivityStatus::Running
                },
            ),
            None,
            part.get("text")
                .and_then(Value::as_str)
                .filter(|text| !text.is_empty())
                .map(ToString::to_string),
            None,
            None,
            None,
        )),
        "file" => {
            let filename = part
                .get("filename")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let image = part
                .get("mime")
                .and_then(Value::as_str)
                .is_some_and(|mime| mime.starts_with("image/"));
            Some(activity(
                id,
                turn_id,
                if image { "imageView" } else { "fileRead" },
                if image { "View image" } else { "Read file" },
                None,
                filename.clone(),
                None,
                None,
                filename
                    .filter(|path| !path.is_empty())
                    .map(|path| vec![path]),
                None,
            ))
        }
        "tool" => Some(project_tool(
            &id,
            turn_id,
            part.get("tool").and_then(Value::as_str).unwrap_or("Tool"),
            part.get("state").and_then(Value::as_object),
        )),
        "compaction" => Some(activity(
            id,
            turn_id,
            "contextCompaction",
            "Context compaction",
            Some(AiSessionTimelineActivityStatus::Completed),
            None,
            None,
            None,
            None,
            None,
        )),
        "retry" => Some(activity(
            id,
            turn_id,
            "retry",
            "Retry",
            Some(AiSessionTimelineActivityStatus::Waiting),
            opencode_error_text(part.get("error").unwrap_or(&Value::Null)),
            None,
            None,
            None,
            None,
        )),
        _ => None,
    }
}

struct OpenCodeToolDescriptor {
    activity_kind: String,
    title: String,
    summary: Option<String>,
    input: Option<String>,
    input_preview: Option<String>,
    paths: Option<Vec<String>>,
    exit_code: Option<i64>,
}

fn tool_descriptor(tool: &str, state: Option<&Map<String, Value>>) -> OpenCodeToolDescriptor {
    let state = state.cloned().unwrap_or_default();
    let input = state
        .get("input")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let metadata = state
        .get("metadata")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let tool_name = tool.to_ascii_lowercase();
    let fallback_title = string_field(&state, "title").unwrap_or_else(|| tool.to_string());
    let (kind, title, summary, input, input_preview, paths, exit_code) = match tool_name.as_str() {
        "bash" | "shell" => (
            "commandExecution",
            "Command",
            None,
            string_field(&input, "command").or_else(|| string_field(&input, "cmd")),
            string_field(&input, "command").or_else(|| string_field(&input, "cmd")),
            None,
            metadata.get("exit").and_then(Value::as_i64),
        ),
        "edit" | "write" => {
            let path = string_field(&input, "filePath")
                .or_else(|| string_field(&input, "filepath"))
                .or_else(|| string_field(&metadata, "filepath"));
            (
                "fileChange",
                if tool_name == "write" {
                    "Write file"
                } else {
                    "Edit file"
                },
                path.clone(),
                string_field(&metadata, "diff").or_else(|| state.get("input").and_then(safe_json)),
                path.clone(),
                path.map(|path| vec![path]),
                None,
            )
        }
        "apply_patch" | "patch" => {
            let files = metadata
                .get("files")
                .and_then(Value::as_array)
                .map(|files| {
                    files
                        .iter()
                        .map(|file| file.as_object().cloned().unwrap_or_default())
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let mut paths = files
                .iter()
                .filter_map(|file| {
                    string_field(file, "movePath")
                        .or_else(|| string_field(file, "filePath"))
                        .or_else(|| string_field(file, "relativePath"))
                })
                .collect::<Vec<_>>();
            let mut seen = HashSet::new();
            paths.retain(|path| seen.insert(path.clone()));
            let summary = if paths.is_empty() {
                fallback_title.clone()
            } else {
                paths.join(", ")
            };
            (
                "fileChange",
                "File changes",
                Some(summary.clone()),
                if files.is_empty() {
                    string_field(&input, "patchText")
                        .or_else(|| state.get("input").and_then(safe_json))
                } else {
                    safe_json(&Value::Array(
                        files
                            .iter()
                            .map(|file| Value::Object(file.clone()))
                            .collect(),
                    ))
                },
                Some(summary),
                (!paths.is_empty()).then_some(paths),
                None,
            )
        }
        "task" => {
            let description = string_field(&input, "description").unwrap_or(fallback_title);
            let agent = string_field(&input, "subagent_type");
            let summary = [
                Some(description.clone()),
                agent.map(|agent| format!("@{agent}")),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" ");
            (
                "collabAgentToolCall",
                "Sub-agent task",
                Some(summary),
                string_field(&input, "prompt").or_else(|| state.get("input").and_then(safe_json)),
                Some(description),
                None,
                None,
            )
        }
        "websearch" => {
            let query = string_field(&input, "query");
            (
                "webSearch",
                "Web search",
                query.clone().or(Some(fallback_title)),
                query
                    .clone()
                    .or_else(|| state.get("input").and_then(safe_json)),
                query,
                None,
                None,
            )
        }
        "list" => {
            let path = string_field(&input, "path");
            (
                "fileList",
                "List",
                path.clone().or(Some(fallback_title)),
                state.get("input").and_then(safe_json),
                path.clone(),
                path.map(|path| vec![path]),
                None,
            )
        }
        "read" => {
            let path =
                string_field(&input, "filePath").or_else(|| string_field(&input, "filepath"));
            let image = state
                .get("attachments")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_object)
                .any(|attachment| {
                    string_field(attachment, "mime").is_some_and(|mime| mime.starts_with("image/"))
                });
            (
                if image { "imageView" } else { "fileRead" },
                if image { "View image" } else { "Read file" },
                path.clone().or(Some(fallback_title)),
                state.get("input").and_then(safe_json),
                path.clone(),
                path.map(|path| vec![path]),
                None,
            )
        }
        "glob" | "grep" => {
            let pattern = string_field(&input, "pattern");
            let path = string_field(&input, "path");
            let summary = [pattern.clone(), path.clone()]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join(" · ");
            (
                "fileSearch",
                if tool_name == "glob" {
                    "Find files"
                } else {
                    "Search files"
                },
                (!summary.is_empty())
                    .then_some(summary)
                    .or(Some(fallback_title)),
                state.get("input").and_then(safe_json),
                pattern.clone().or(path.clone()),
                path.map(|path| vec![path]),
                None,
            )
        }
        "webfetch" => {
            let url = string_field(&input, "url");
            (
                "webFetch",
                "Fetch URL",
                url.clone().or(Some(fallback_title)),
                url.clone(),
                url,
                None,
                None,
            )
        }
        "todowrite" => {
            let count = input
                .get("todos")
                .and_then(Value::as_array)
                .map(Vec::len)
                .unwrap_or_default();
            let summary = if count == 0 {
                fallback_title
            } else {
                format!("{count} task{}", if count == 1 { "" } else { "s" })
            };
            (
                "todoUpdate",
                "Update tasks",
                Some(summary.clone()),
                state.get("input").and_then(safe_json),
                Some(summary),
                None,
                None,
            )
        }
        "question" => {
            let count = input
                .get("questions")
                .and_then(Value::as_array)
                .map(Vec::len)
                .unwrap_or_default();
            let summary = if count == 0 {
                fallback_title
            } else {
                format!("{count} question{}", if count == 1 { "" } else { "s" })
            };
            (
                "userQuestion",
                "Ask user",
                Some(summary.clone()),
                state.get("input").and_then(safe_json),
                Some(summary),
                None,
                None,
            )
        }
        "skill" => {
            let name = string_field(&input, "name");
            (
                "skillLoad",
                "Load skill",
                name.clone().or(Some(fallback_title)),
                state.get("input").and_then(safe_json),
                name,
                None,
                None,
            )
        }
        "plan_exit" => (
            "exitedPlanMode",
            "Exit plan mode",
            (fallback_title != tool).then_some(fallback_title),
            state.get("input").and_then(safe_json),
            None,
            None,
            None,
        ),
        _ => (
            "dynamicToolCall",
            tool,
            (fallback_title != tool).then_some(fallback_title),
            state.get("input").and_then(safe_json),
            state.get("input").and_then(safe_json),
            None,
            None,
        ),
    };
    OpenCodeToolDescriptor {
        activity_kind: kind.to_string(),
        title: title.to_string(),
        summary,
        input,
        input_preview,
        paths,
        exit_code,
    }
}

fn project_current_tool(part: &Value) -> Option<Value> {
    if part_type(part) != Some("tool") {
        return None;
    }
    let state = part.get("state")?.as_object()?;
    if !matches!(
        state.get("status").and_then(Value::as_str),
        Some("pending" | "running")
    ) {
        return None;
    }
    project_tool_summary(part)
}

fn project_tool_summary(part: &Value) -> Option<Value> {
    if part_type(part) != Some("tool") {
        return None;
    }
    let state = part.get("state").and_then(Value::as_object);
    let descriptor = tool_descriptor(
        part.get("tool").and_then(Value::as_str).unwrap_or("Tool"),
        state,
    );
    let mut projected = json!({
        "id": part.get("id")?, "kind": descriptor.activity_kind, "name": descriptor.title,
    });
    if let Some(preview) = descriptor.input_preview {
        projected["inputPreview"] = json!(truncate_utf16(&preview, 500));
    }
    if let Some(start) = state
        .and_then(|state| state.get("time"))
        .and_then(|time| time.get("start"))
        .and_then(Value::as_f64)
    {
        projected["startedAt"] = json!(iso_from_millis(start));
    }
    Some(projected)
}

fn project_tool(
    id: &str,
    turn_id: &str,
    tool: &str,
    state: Option<&Map<String, Value>>,
) -> AiSessionTimelineItem {
    let descriptor = tool_descriptor(tool, state);
    let empty = Map::new();
    let state = state.unwrap_or(&empty);
    let raw_output = state
        .get("output")
        .and_then(Value::as_str)
        .or_else(|| state.get("error").and_then(Value::as_str))
        .or_else(|| {
            state
                .get("metadata")?
                .get("output")?
                .as_str()
                .filter(|text| !text.is_empty())
        });
    let (output, output_truncated, output_totals) = crate::timeline::bounded_activity_output(
        raw_output.map(str::to_owned),
        &descriptor.activity_kind,
    );
    let (input, change_truncated, input_totals) = if descriptor.activity_kind == "fileChange" {
        crate::timeline::bounded_activity_output(descriptor.input, &descriptor.activity_kind)
    } else {
        (descriptor.input, false, None)
    };
    let failed_exit = descriptor.activity_kind == "commandExecution"
        && descriptor.exit_code.is_some_and(|exit| exit != 0);
    let status = match (state.get("status").and_then(Value::as_str), failed_exit) {
        (Some("completed"), true) | (Some("error"), _) => AiSessionTimelineActivityStatus::Failed,
        (Some("completed"), false) => AiSessionTimelineActivityStatus::Completed,
        (Some("pending"), _) => AiSessionTimelineActivityStatus::Waiting,
        _ => AiSessionTimelineActivityStatus::Running,
    };
    let duration_ms = state
        .get("time")
        .and_then(Value::as_object)
        .and_then(|time| {
            let start = time.get("start")?.as_f64()?;
            let end = time.get("end")?.as_f64()?;
            Some((end - start).max(0.0) as u64)
        });
    AiSessionTimelineItem::Activity {
        id: id.to_string(),
        turn_id: turn_id.to_string(),
        activity_kind: descriptor.activity_kind,
        title: descriptor.title,
        status: Some(status),
        summary: descriptor.summary,
        input,
        output,
        output_truncated: output_truncated || change_truncated,
        file_change_totals: output_totals.or(input_totals),
        paths: descriptor.paths,
        exit_code: descriptor.exit_code,
        duration_ms,
    }
}

#[allow(clippy::too_many_arguments)]
fn activity(
    id: String,
    turn_id: &str,
    kind: &str,
    title: &str,
    status: Option<AiSessionTimelineActivityStatus>,
    summary: Option<String>,
    output: Option<String>,
    input: Option<String>,
    paths: Option<Vec<String>>,
    exit_code: Option<i64>,
) -> AiSessionTimelineItem {
    let (output, output_truncated, file_change_totals) =
        crate::timeline::bounded_activity_output(output, kind);
    AiSessionTimelineItem::Activity {
        id,
        turn_id: turn_id.to_string(),
        activity_kind: kind.to_string(),
        title: title.to_string(),
        status,
        summary,
        input,
        output,
        output_truncated,
        file_change_totals,
        paths,
        exit_code,
        duration_ms: None,
    }
}

fn retry_activity(turn_id: &str, message: &str, completed: bool) -> AiSessionTimelineItem {
    activity(
        format!("opencode_retry:{turn_id}"),
        turn_id,
        "retry",
        "Retry",
        Some(if completed {
            AiSessionTimelineActivityStatus::Completed
        } else {
            AiSessionTimelineActivityStatus::Waiting
        }),
        Some(raw_bounded(message, 4000).unwrap_or_default()),
        None,
        None,
        None,
        None,
    )
}

fn permission_rules(
    mode: Option<AiSessionPermissionMode>,
    enabled_tools: Option<&[String]>,
    current: &[Value],
) -> Option<Vec<Value>> {
    if mode.is_none() && enabled_tools.is_none() {
        return None;
    }
    let mut rules = match mode {
        Some(AiSessionPermissionMode::FullAccess) => {
            vec![json!({ "permission": "*", "pattern": "*", "action": "allow" })]
        }
        Some(AiSessionPermissionMode::AutoReview) => vec![
            json!({ "permission": "*", "pattern": "*", "action": "ask" }),
            json!({ "permission": "read", "pattern": "*", "action": "allow" }),
            json!({ "permission": "grep", "pattern": "*", "action": "allow" }),
            json!({ "permission": "glob", "pattern": "*", "action": "allow" }),
        ],
        Some(AiSessionPermissionMode::Ask) => {
            vec![json!({ "permission": "*", "pattern": "*", "action": "ask" })]
        }
        None => current
            .iter()
            .filter(|rule| {
                !rule
                    .get("permission")
                    .and_then(Value::as_str)
                    .is_some_and(|name| AI_SESSION_AGENT_TOOL_NAMES.contains(&name))
            })
            .cloned()
            .collect(),
    };
    if let Some(enabled_tools) = enabled_tools {
        let enabled = enabled_tools
            .iter()
            .map(String::as_str)
            .collect::<HashSet<_>>();
        rules.extend(AI_SESSION_AGENT_TOOL_NAMES.iter().map(|permission| {
            json!({
                "permission": permission,
                "pattern": "*",
                "action": if enabled.contains(permission) { "allow" } else { "deny" }
            })
        }));
    }
    Some(rules)
}

fn same_model_selection(left: &AiSessionModelSelection, right: &AiSessionModelSelection) -> bool {
    left.same_selection(right)
}

fn opencode_provider_id(selection: &crate::AiSessionEntityModelSelection) -> String {
    format!("task-handoff-{}", selection.model_entity_id)
}

fn next_user_message_id(messages: &[Value], through_turn_id: &str) -> Option<Option<String>> {
    let mut messages = messages.to_vec();
    messages.sort_by(|left, right| {
        message_created(left)
            .partial_cmp(&message_created(right))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let index = messages.iter().position(|message| {
        message_role(message) == Some("user") && message_id(message) == Some(through_turn_id)
    })?;
    Some(
        messages[index + 1..]
            .iter()
            .find(|message| message_role(message) == Some("user"))
            .and_then(message_id)
            .map(ToString::to_string),
    )
}

fn conversation_attachments(parts: &[Value]) -> Vec<AiSessionConversationAttachment> {
    parts
        .iter()
        .filter(|part| part_type(part) == Some("file"))
        .filter_map(|part| {
            let mime = part
                .get("mime")
                .and_then(Value::as_str)
                .unwrap_or("application/octet-stream");
            Some(AiSessionConversationAttachment {
                id: part.get("id")?.as_str()?.to_string(),
                kind: if mime.starts_with("image/") {
                    AiSessionAttachmentKind::Image
                } else {
                    AiSessionAttachmentKind::File
                },
                name: part
                    .get("filename")
                    .and_then(Value::as_str)
                    .unwrap_or("attachment")
                    .to_string(),
                mime: mime.to_string(),
                size: 0,
                content_state:
                    controlled_instance_protocol::AiSessionAttachmentContentState::Available,
            })
        })
        .collect()
}

fn latest_user_model(messages: &[Value]) -> Option<(String, String, Option<String>)> {
    messages
        .iter()
        .rev()
        .find(|message| message_role(message) == Some("user"))
        .and_then(|message| message.get("info"))
        .and_then(|info| info.get("model"))
        .and_then(Value::as_object)
        .and_then(|model| {
            Some((
                model.get("providerID")?.as_str()?.to_string(),
                model.get("modelID")?.as_str()?.to_string(),
                model
                    .get("variant")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
            ))
        })
}

fn permission_summary(permission: &Value) -> String {
    let action = permission
        .get("action")
        .or_else(|| permission.get("permission"))
        .and_then(Value::as_str)
        .unwrap_or("permission");
    let resources = permission
        .get("resources")
        .or_else(|| permission.get("patterns"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|resource| !resource.is_empty())
        .collect::<Vec<_>>()
        .join(": ");
    let summary = if resources.is_empty() {
        action.to_string()
    } else {
        format!("{action}: {resources}")
    };
    controlled_instance_core::text::truncate_utf16(&summary, 1000)
}

fn opencode_error_text(value: &Value) -> Option<String> {
    if value.is_null() {
        return None;
    }
    if let Some(value) = value.as_str() {
        return (!value.is_empty())
            .then(|| controlled_instance_core::text::truncate_utf16(value, 4000));
    }
    let name = value.get("name").and_then(Value::as_str);
    if name == Some("MessageAbortedError") {
        return None;
    }
    let message = value
        .get("data")
        .and_then(|data| data.get("message"))
        .and_then(Value::as_str)
        .or_else(|| value.get("message").and_then(Value::as_str))
        .filter(|message| !message.is_empty());
    Some(match message {
        Some(message) => controlled_instance_core::text::truncate_utf16(message, 4000),
        None => controlled_instance_core::text::truncate_utf16(&value.to_string(), 4000),
    })
}

fn message_role(message: &Value) -> Option<&str> {
    message
        .get("info")
        .and_then(|info| info.get("role"))
        .and_then(Value::as_str)
}

fn message_id(message: &Value) -> Option<&str> {
    message
        .get("info")
        .and_then(|info| info.get("id"))
        .and_then(Value::as_str)
}

fn message_created(message: &Value) -> f64 {
    message
        .get("info")
        .and_then(|info| info.get("time"))
        .and_then(|time| time.get("created"))
        .and_then(Value::as_f64)
        .unwrap_or(0.0)
}

fn message_parts(message: &Value) -> &[Value] {
    message
        .get("parts")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn part_type(part: &Value) -> Option<&str> {
    part.get("type").and_then(Value::as_str)
}

fn is_visible_text_part(part: &Value) -> bool {
    part_type(part) == Some("text")
        && part.get("synthetic").and_then(Value::as_bool) != Some(true)
        && part.get("ignored").and_then(Value::as_bool) != Some(true)
}

fn active_phase(messages: &[Value]) -> &'static str {
    let assistant_parts = messages
        .iter()
        .filter(|message| message_role(message) == Some("assistant"))
        .flat_map(message_parts)
        .collect::<Vec<_>>();
    if assistant_parts.iter().any(|part| {
        part_type(part) == Some("tool")
            && part
                .get("state")
                .and_then(|state| state.get("status"))
                .and_then(Value::as_str)
                .is_some_and(|status| matches!(status, "pending" | "running"))
    }) {
        "tool"
    } else if assistant_parts.last().and_then(|part| part_type(part)) == Some("reasoning") {
        "thinking"
    } else {
        "responding"
    }
}

fn string_field(value: &Map<String, Value>, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .map(ToString::to_string)
}

fn safe_json(value: &Value) -> Option<String> {
    Some(value.to_string())
}

fn compact_field(value: &Map<String, Value>, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string)
}

fn in_session_scope<'session>(
    directory: &str,
    roots: &[PathBuf],
    tracked: impl FnOnce() -> Option<&'session OpenCodeTrackedSession>,
) -> bool {
    let path = Path::new(directory);
    within_roots(directory, roots)
        || (path.is_absolute() && tracked().is_some_and(|session| path == Path::new(&session.cwd)))
}

fn within_roots(directory: &str, roots: &[PathBuf]) -> bool {
    let Ok(directory) = Path::new(directory).canonicalize() else {
        return false;
    };
    roots.iter().any(|root| {
        root.canonicalize()
            .map(|root| directory == root || directory.starts_with(root))
            .unwrap_or(false)
    })
}

fn opencode_reconnect_delay(attempt: u32) -> Duration {
    OPENCODE_RECONNECT_BASE
        .saturating_mul(1_u32 << attempt.min(6))
        .min(OPENCODE_RECONNECT_MAX)
}

fn parse_global_event(data: &str) -> Result<Value, ProviderError> {
    let mut event = serde_json::from_str::<Value>(data).map_err(|error| {
        ProviderError::new(
            "OPENCODE_EVENT_STREAM_INVALID",
            format!("OpenCode returned malformed SSE JSON: {error}"),
            502,
        )
    })?;
    if !event.is_object() {
        return Err(ProviderError::new(
            "OPENCODE_EVENT_STREAM_INVALID",
            "OpenCode SSE event must be an object.",
            502,
        ));
    }
    if let Some(directory) = event.get("directory") {
        let Some(directory) = directory.as_str() else {
            return Err(ProviderError::new(
                "OPENCODE_EVENT_STREAM_INVALID",
                "OpenCode SSE directory must be a string.",
                502,
            ));
        };
        if directory.chars().count() > 4096 {
            return Err(ProviderError::new(
                "OPENCODE_EVENT_STREAM_INVALID",
                "OpenCode SSE directory exceeds 4096 characters.",
                502,
            ));
        }
    }
    {
        let payload = event
            .get_mut("payload")
            .and_then(Value::as_object_mut)
            .ok_or_else(|| {
                ProviderError::new(
                    "OPENCODE_EVENT_STREAM_INVALID",
                    "OpenCode SSE payload must be an object.",
                    502,
                )
            })?;
        let event_type = payload
            .get("type")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| {
                ProviderError::new(
                    "OPENCODE_EVENT_STREAM_INVALID",
                    "OpenCode SSE payload type must be a non-empty string.",
                    502,
                )
            })?
            .to_string();
        payload.insert("type".to_string(), Value::String(event_type));
        if let Some(properties) = payload.get("properties") {
            if !properties.is_object() {
                return Err(ProviderError::new(
                    "OPENCODE_EVENT_STREAM_INVALID",
                    "OpenCode SSE payload properties must be an object.",
                    502,
                ));
            }
        } else {
            payload.insert("properties".to_string(), Value::Object(Map::new()));
        }
    }
    if event.get("directory").is_none() {
        event
            .as_object_mut()
            .expect("validated SSE event object")
            .insert("directory".to_string(), Value::String(String::new()));
    }
    Ok(event)
}

fn next_sse_frame(buffer: &mut Vec<u8>) -> Option<String> {
    let lf = buffer.windows(2).position(|bytes| bytes == b"\n\n");
    let crlf = buffer.windows(4).position(|bytes| bytes == b"\r\n\r\n");
    let (index, length) = match (lf, crlf) {
        (Some(lf), Some(crlf)) if crlf < lf => (crlf, 4),
        (Some(lf), _) => (lf, 2),
        (None, Some(crlf)) => (crlf, 4),
        (None, None) => return None,
    };
    // Network chunks can split a UTF-8 code point. ASCII frame delimiters
    // cannot, so decode only complete frames using the standard UTF-8 decoder.
    let frame = String::from_utf8_lossy(&buffer[..index]).into_owned();
    buffer.drain(..index + length);
    Some(frame)
}

fn is_reasoning_effort(value: &str) -> bool {
    matches!(
        value,
        "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra"
    )
}

fn is_default_opencode_session_title(title: &str) -> bool {
    title
        .strip_prefix("New session - ")
        .is_some_and(|timestamp| {
            timestamp.len() == 24
                && timestamp.ends_with('Z')
                && DateTime::parse_from_rfc3339(timestamp).is_ok()
        })
}

fn session_archived(session: &Value) -> bool {
    session.get("time").is_some_and(archived_time)
}

fn archived_time(time: &Value) -> bool {
    time.get("archived").and_then(Value::as_f64).is_some()
}

fn encode_path(value: &str) -> String {
    let mut url = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            url.push(byte as char);
        } else {
            url.push_str(&format!("%{byte:02X}"));
        }
    }
    url
}

fn raw_bounded(value: &str, limit: usize) -> Option<String> {
    (!value.is_empty()).then(|| controlled_instance_core::text::truncate_utf16(value, limit))
}

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

#[allow(dead_code)]
fn iso_from_millis(value: f64) -> String {
    DateTime::from_timestamp_millis(value as i64)
        .map(|value| value.to_rfc3339_opts(SecondsFormat::Millis, true))
        .unwrap_or_else(now_iso)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{AiSessionReference, ProviderAttachment};
    use axum::{
        body::{to_bytes, Body},
        extract::State,
        response::{IntoResponse, Response},
        routing::any,
        Json, Router,
    };
    use controlled_instance_protocol::{
        AiSessionMessageAttachmentMeta, AiSessionMessageAttachmentSourceType,
    };
    use std::{
        collections::VecDeque,
        convert::Infallible,
        sync::{atomic::AtomicUsize, Mutex as StdMutex},
    };

    #[test]
    fn part_projections_match_the_shared_node_fixtures() {
        let fixtures: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/opencode-projection-parity.json"
        ))
        .expect("fixtures");
        let mut mismatches = Vec::new();
        for fixture in fixtures["parts"].as_array().expect("part fixtures") {
            let projected =
                serde_json::to_value(project_part(&fixture["part"], "u1")).expect("projection");
            if projected != fixture["expected"] {
                mismatches.push(format!(
                    "{}: actual={projected}, expected={}",
                    fixture["name"], fixture["expected"]
                ));
            }
        }
        assert!(mismatches.is_empty(), "{}", mismatches.join("\n"));
    }

    #[test]
    fn session_projections_match_the_shared_node_fixtures() {
        let fixtures: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/opencode-projection-parity.json"
        ))
        .expect("fixtures");
        let mut mismatches = Vec::new();
        for fixture in fixtures["sessions"].as_array().expect("session fixtures") {
            let input = &fixture["input"];
            let projection = project_session(OpenCodeProjectionInput {
                session: &input["session"],
                status: &input["status"],
                messages: input["messages"].as_array().expect("messages"),
                permissions: input["permissions"].as_array().expect("permissions"),
                retry_activities: &[],
                terminal_error: None,
                model_selection_projector: None,
                conversation_attachment_resolver: None,
            });
            let projected = json!({
                "lastMessage": projection.last_message,
                "lastMessageItemId": projection.last_message_item_id,
                "currentTool": projection.current_tool, "summary": projection.summary,
                "turnLastMessages": projection.turns.iter().map(|turn| turn.get("lastMessage").cloned().unwrap_or(Value::Null)).collect::<Vec<_>>(),
            });
            if projected != fixture["expected"] {
                mismatches.push(format!(
                    "{}: actual={projected}, expected={}",
                    fixture["name"], fixture["expected"]
                ));
            }
        }
        assert!(mismatches.is_empty(), "{}", mismatches.join("\n"));
    }

    #[tokio::test]
    async fn workspace_references_are_projected_into_the_prompt_text_part() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("src").join("nested")).unwrap();
        std::fs::write(root.path().join("src").join("main.ts"), "export {};\n").unwrap();
        let session: AiSession = serde_json::from_value(json!({
            "id": "session_references",
            "agent": "opencode",
            "providerSessionId": "provider_references",
            "cwd": root.path().to_string_lossy(),
            "status": "idle",
            "phase": "unknown"
        }))
        .unwrap();
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint: "http://127.0.0.1:1".to_string(),
            roots: vec![root.path().to_path_buf()],
        }));
        let input = ProviderMessage {
            message: "Review these".to_string(),
            attachments: Vec::new(),
            references: vec![
                AiSessionReference {
                    kind: "file".to_string(),
                    name: "main.ts".to_string(),
                    path: "src/main.ts".to_string(),
                },
                AiSessionReference {
                    kind: "directory".to_string(),
                    name: "nested".to_string(),
                    path: "src/nested".to_string(),
                },
            ],
            permission_mode: None,
            message_id: None,
            user_message_attachments: Vec::new(),
            story_agent_tools: None,
        };
        let references = resolve_references(&session, &input.references, true).unwrap();
        let parts = provider
            .prompt_parts(&session, &input, &references)
            .await
            .unwrap();

        assert_eq!(
            parts,
            vec![json!({
                "type": "text",
                "text": "Review these\n\n文件路径：src/main.ts\n目录路径：src/nested"
            })]
        );
    }

    #[tokio::test]
    async fn resource_dispatch_context_reaches_opencode_as_one_text_part_without_native_mentions() {
        let root = tempfile::tempdir().unwrap();
        let session: AiSession = serde_json::from_value(json!({
            "id": "session_resource_context",
            "agent": "opencode",
            "providerSessionId": "provider_resource_context",
            "cwd": root.path().to_string_lossy(),
            "status": "idle",
            "phase": "unknown"
        }))
        .unwrap();
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint: "http://127.0.0.1:1".to_string(),
            roots: vec![root.path().to_path_buf()],
        }));
        let context = "[Referenced resources - metadata only]\nAI Session: Planner\n- reference: session://ins_resource_dispatch/ses_target\n[/Referenced resources]";
        let message = format!("Inspect resources\n\n{context}");
        let input = ProviderMessage {
            message: message.clone(),
            attachments: Vec::new(),
            references: Vec::new(),
            permission_mode: None,
            message_id: Some("msg_resource_context".to_string()),
            user_message_attachments: Vec::new(),
            story_agent_tools: None,
        };
        let references = resolve_references(&session, &input.references, true).unwrap();
        let parts = provider
            .prompt_parts(&session, &input, &references)
            .await
            .unwrap();

        assert_eq!(parts, vec![json!({ "type": "text", "text": message })]);
        assert!(!parts
            .iter()
            .any(|part| part.get("type").and_then(Value::as_str) == Some("mention")));
    }

    #[tokio::test]
    async fn skills_use_command_only_for_one_skill_without_system_instructions() {
        let root = tempfile::tempdir().unwrap();
        let docs_dir = root.path().join("skills/docs");
        let audit_dir = root.path().join("skills/audit");
        std::fs::create_dir_all(&docs_dir).unwrap();
        std::fs::create_dir_all(&audit_dir).unwrap();
        fs::write(
            docs_dir.join("SKILL.md"),
            "---\nname: docs\ndescription: Read docs\n---\nUse the docs workflow.\n",
        )
        .unwrap();
        fs::write(
            audit_dir.join("SKILL.md"),
            "---\nname: audit\ndescription: Audit\n---\nAudit every change.\n",
        )
        .unwrap();
        let docs = fs::canonicalize(docs_dir.join("SKILL.md")).unwrap();
        let audit = fs::canonicalize(audit_dir.join("SKILL.md")).unwrap();
        let mut fake = fixture();
        fake.skills = json!([
            { "name": "docs", "description": "Read docs", "location": docs.display().to_string() },
            { "name": "audit", "description": "Audit", "location": audit.display().to_string() },
            { "name": "bad name", "location": root.path().join("bad/SKILL.md").display().to_string() }
        ]);
        let requests = fake.requests.clone();
        let endpoint = start_fake(fake).await;
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![root.path().to_path_buf()],
        }));
        let session = opencode_session("s1", &root.path().to_string_lossy());
        let input = |message: &str, message_id: &str, references: Vec<AiSessionReference>| {
            ProviderMessage {
                message: message.to_string(),
                attachments: Vec::new(),
                references,
                permission_mode: None,
                message_id: Some(message_id.to_string()),
                user_message_attachments: Vec::new(),
                story_agent_tools: None,
            }
        };

        let single_skill = |id| {
            input(
                "Review this",
                id,
                vec![AiSessionReference {
                    kind: "skill".to_string(),
                    name: "docs".to_string(),
                    path: docs.display().to_string(),
                }],
            )
        };
        provider
            .submit_message(&session, single_skill("msg_announced_skill"))
            .await
            .expect("single skill with brief tool updates");
        {
            let mut captured = requests.lock().unwrap();
            let prompt = captured
                .iter()
                .find(|request| request.path == "/session/s1/prompt_async")
                .expect("prompt with system instructions");
            assert_eq!(prompt.body["system"], BRIEF_TOOL_UPDATES);
            let text = prompt.body["parts"][0]["text"].as_str().unwrap();
            assert!(text.contains("Use the docs workflow."));
            assert!(text.ends_with("Review this"));
            captured.clear();
        }
        provider.set_brief_tool_updates(false);
        provider
            .submit_message(&session, single_skill("msg_single_skill"))
            .await
            .expect("single skill");
        {
            let captured = requests.lock().unwrap();
            let command = captured
                .iter()
                .find(|request| request.path == "/session/s1/command")
                .expect("command request");
            assert_eq!(command.body["command"], "docs");
            assert_eq!(command.body["arguments"], "Review this");
            assert!(!captured
                .iter()
                .any(|request| request.path == "/session/s1/prompt_async"));
        }
        requests.lock().unwrap().clear();

        provider
            .submit_message(
                &session,
                input(
                    "Review both",
                    "msg_multiple_skills",
                    vec![
                        AiSessionReference {
                            kind: "skill".to_string(),
                            name: "docs".to_string(),
                            path: docs.display().to_string(),
                        },
                        AiSessionReference {
                            kind: "skill".to_string(),
                            name: "audit".to_string(),
                            path: audit.display().to_string(),
                        },
                    ],
                ),
            )
            .await
            .expect("multiple skills");
        let captured = requests.lock().unwrap();
        let prompt = captured
            .iter()
            .find(|request| request.path == "/session/s1/prompt_async")
            .expect("prompt request");
        let text = prompt.body["parts"]
            .as_array()
            .unwrap()
            .iter()
            .find(|part| part["type"] == "text")
            .and_then(|part| part["text"].as_str())
            .expect("skill text");
        assert!(text.contains("<skill_content name=\"docs\">"));
        assert!(text.contains("Use the docs workflow."));
        assert!(text.contains("<skill_content name=\"audit\">"));
        assert!(text.contains("Audit every change."));
        assert!(text.ends_with("Review both"));
        assert!(!captured
            .iter()
            .any(|request| request.path == "/session/s1/command"));
    }

    #[derive(Clone)]
    struct FakeOpenCode {
        session: Value,
        skills: Value,
        global_sessions: Vec<Value>,
        project_sessions: Vec<Value>,
        global_discovery_fails: bool,
        delete_missing: bool,
        status: Value,
        messages: Value,
        permissions: Value,
        requests: Arc<StdMutex<Vec<CapturedRequest>>>,
        response: Value,
    }

    #[derive(Debug, Clone)]
    struct CapturedRequest {
        method: String,
        path: String,
        query: Option<String>,
        body: Value,
    }

    struct TestConnection {
        endpoint: String,
        roots: Vec<PathBuf>,
    }

    #[async_trait]
    impl OpenCodeConnectionProvider for TestConnection {
        async fn connection(&self) -> Result<OpenCodeConnection, ProviderError> {
            Ok(OpenCodeConnection {
                endpoint: self.endpoint.clone(),
                headers: BTreeMap::new(),
            })
        }

        fn workspace_roots(&self) -> Vec<PathBuf> {
            self.roots.clone()
        }
    }

    async fn fake_opencode(
        State(state): State<FakeOpenCode>,
        request: axum::extract::Request,
    ) -> Response {
        let method = request.method().to_string();
        let path = request.uri().path().to_string();
        let query = request.uri().query().map(ToString::to_string);
        let bytes = to_bytes(request.into_body(), usize::MAX)
            .await
            .unwrap_or_default();
        let body = serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null);
        state
            .requests
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(CapturedRequest {
                method: method.clone(),
                path: path.clone(),
                query,
                body,
            });
        let value = match (method.as_str(), path.as_str()) {
            ("GET", "/global/health") => json!({ "healthy": true, "version": "1.0.0-test" }),
            ("GET", "/experimental/session") if state.global_discovery_fails => {
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    "global discovery unavailable",
                )
                    .into_response()
            }
            ("GET", "/experimental/session") => {
                json!({ "data": state.global_sessions, "nextCursor": Value::Null })
            }
            ("GET", "/session") => json!(state.project_sessions),
            ("GET", "/session/s1") => state.session.clone(),
            ("GET", "/session/status") => state.status.clone(),
            ("GET", "/session/s1/message") => state.messages.clone(),
            ("GET", "/permission") => state.permissions.clone(),
            ("GET", "/skill") => state.skills.clone(),
            ("DELETE", "/session/s1") if state.delete_missing => {
                return (StatusCode::NOT_FOUND, "session not found").into_response()
            }
            ("POST", "/session")
            | ("PATCH", "/session/s1")
            | ("PATCH", "/session/forked")
            | ("POST", "/session/s1/fork")
            | ("POST", "/session/s1/prompt_async")
            | ("POST", "/session/s1/command")
            | ("POST", "/session/s1/abort")
            | ("POST", "/permission/p1/reply") => state.response.clone(),
            ("GET", "/global/event") => {
                return (
                    [(axum::http::header::CONTENT_TYPE, "text/event-stream")],
                    "data: {\"payload\":{\"type\":\"sync\",\"properties\":{}}}\n\n",
                )
                    .into_response()
            }
            _ => return (StatusCode::NOT_FOUND, path).into_response(),
        };
        Json(value).into_response()
    }

    async fn start_fake(state: FakeOpenCode) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("listener");
        let address = listener.local_addr().expect("listener address");
        let app = Router::new().fallback(any(fake_opencode)).with_state(state);
        tokio::spawn(async move {
            axum::serve(listener, app)
                .await
                .expect("fake OpenCode server");
        });
        format!("http://{address}")
    }

    fn story_context_parity() -> Value {
        serde_json::from_str(include_str!(
            "../../../../test/fixtures/story-context-provider-parity.json"
        ))
        .expect("Story context provider parity fixture")
    }

    fn fixture() -> FakeOpenCode {
        FakeOpenCode {
            session: json!({
                "id": "s1",
                "directory": "/tmp/workspace",
                "title": "OpenCode fixture",
                "model": {
                    "id": "gpt-upstream",
                    "providerID": "task-handoff-model_entity_1",
                    "variant": "high"
                },
                "time": { "created": 1, "updated": 10 }
            }),
            skills: json!([]),
            global_sessions: Vec::new(),
            project_sessions: Vec::new(),
            global_discovery_fails: false,
            delete_missing: false,
            status: json!({ "s1": { "type": "busy" } }),
            messages: json!([
                {
                    "info": {
                        "id": "u1",
                        "sessionID": "s1",
                        "role": "user",
                        "time": { "created": 1 },
                        "model": {
                            "providerID": "task-handoff-model_entity_1",
                            "modelID": "gpt-upstream",
                            "variant": "high"
                        }
                    },
                    "parts": [{ "id": "user-text", "sessionID": "s1", "messageID": "u1", "type": "text", "text": "hello" }]
                },
                {
                    "info": {
                        "id": "a1",
                        "sessionID": "s1",
                        "role": "assistant",
                        "parentID": "u1",
                        "time": { "created": 2 }
                    },
                    "parts": [
                        {
                            "id": "tool-1",
                            "sessionID": "s1",
                            "messageID": "a1",
                            "type": "tool",
                            "tool": "bash",
                            "state": {
                                "status": "running",
                                "input": { "command": "echo hello" },
                                "time": { "start": 3 }
                            }
                        },
                        {
                            "id": "assistant-text",
                            "sessionID": "s1",
                            "messageID": "a1",
                            "type": "text",
                            "text": "working"
                        }
                    ]
                }
            ]),
            permissions: json!([
                {
                    "id": "p1",
                    "sessionID": "s1",
                    "action": "bash",
                    "resources": ["echo hello"]
                }
            ]),
            requests: Arc::new(StdMutex::new(Vec::new())),
            response: json!({ "id": "s1", "directory": "/tmp/workspace", "title": "OpenCode fixture", "time": { "created": 1, "updated": 10 } }),
        }
    }

    #[test]
    fn projection_matches_open_code_wire_semantics() {
        let fixture = fixture();
        let projection = project_session(OpenCodeProjectionInput {
            session: &fixture.session,
            status: &fixture.status["s1"],
            messages: fixture.messages.as_array().expect("messages"),
            permissions: fixture.permissions.as_array().expect("permissions"),
            retry_activities: &[],
            terminal_error: None,
            model_selection_projector: None,
            conversation_attachment_resolver: None,
        });
        assert_eq!(projection.lifecycle, "waiting");
        assert_eq!(projection.phase, "approval");
        assert_eq!(projection.active_turn_id.as_deref(), Some("u1"));
        assert_eq!(projection.last_message.as_deref(), Some("working"));
        assert_eq!(
            projection.last_message_item_id.as_deref(),
            Some("assistant-text")
        );
        assert!(
            projection.model_selection.is_none(),
            "Unknown OpenCode models must remain unprojected like Node."
        );
        assert_eq!(projection.reasoning_effort.as_deref(), Some("high"));
        assert_eq!(projection.turns.len(), 1);
        assert_eq!(projection.turns[0]["id"], "u1");
        assert_eq!(projection.turns[0]["status"], "waiting");
        assert_eq!(projection.turns[0]["phase"], "approval");
        assert_eq!(projection.turns[0]["lastMessage"], "working");
        assert_eq!(projection.turns[0]["userPrompt"], "hello");
        assert!(projection.timeline.iter().any(|item| matches!(
            item,
            AiSessionTimelineItem::Activity {
                id,
                activity_kind,
                status: Some(AiSessionTimelineActivityStatus::Running),
                ..
            } if id == "tool-1" && activity_kind == "commandExecution"
        )));
        assert_eq!(projection.active_tool_count, 1);
    }

    #[test]
    fn title_generation_consumes_the_attempt_even_when_prerequisites_are_missing() {
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint: "http://127.0.0.1:1".into(),
            roots: vec![PathBuf::from("/tmp")],
        }));
        provider.arm_title_generation("s1");
        provider.maybe_generate_title("s1", "/tmp", "first message", "New session - 2026-11-04");
        provider.arm_title_generation("s1");
        let aux = provider.aux.read().unwrap();
        assert!(aux.attempted_title_sessions.contains("s1"));
        assert!(!aux.armed_title_sessions.contains("s1"));
    }

    #[test]
    fn projection_preserves_stored_attachment_identity_in_turns_and_timeline() {
        let fixture = fixture();
        let stored = AiSessionConversationAttachment {
            id: "att_stored".into(),
            kind: AiSessionAttachmentKind::File,
            name: "report.pdf".into(),
            mime: "application/pdf".into(),
            size: 123,
            content_state: controlled_instance_protocol::AiSessionAttachmentContentState::Available,
        };
        let resolve = |message_id: &str| {
            if message_id == "u1" {
                vec![stored.clone()]
            } else {
                Vec::new()
            }
        };
        let projection = project_session(OpenCodeProjectionInput {
            session: &fixture.session,
            status: &fixture.status["s1"],
            messages: fixture.messages.as_array().unwrap(),
            permissions: &[],
            retry_activities: &[],
            terminal_error: None,
            model_selection_projector: None,
            conversation_attachment_resolver: Some(&resolve),
        });
        assert_eq!(
            projection.turns[0]["userMessages"][0]["attachments"][0]["id"],
            "att_stored"
        );
        assert_eq!(
            projection.turns[0]["userMessages"][0]["attachments"][0]["size"],
            123
        );
        assert!(projection.timeline.iter().any(|item| matches!(item,
            AiSessionTimelineItem::UserMessage { attachments: Some(attachments), .. }
                if attachments == &vec![stored.clone()]
        )));
    }

    #[tokio::test]
    async fn repeated_reconcile_publishes_atomic_snapshots_without_synthetic_lifecycle() {
        let fixture = fixture();
        let endpoint = start_fake(fixture.clone()).await;
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![PathBuf::from("/tmp")],
        }));
        let mut events = provider.subscribe_events().expect("events");
        provider
            .reconcile_and_emit("s1", "/tmp/workspace")
            .await
            .expect("first reconcile");
        provider
            .reconcile_and_emit("s1", "/tmp/workspace")
            .await
            .expect("second reconcile");
        let mut snapshots = Vec::new();
        while let Ok(event) = events.try_recv() {
            match event {
                ProviderEvent::AdapterSnapshot { snapshot, .. } => snapshots.push(*snapshot),
                ProviderEvent::ThreadDiscovered { .. } => {}
                other => panic!("snapshot must not synthesize realtime lifecycle: {other:?}"),
            }
        }
        assert_eq!(snapshots.len(), 2);
        let mut session: AiSession = serde_json::from_value(json!({
            "id":"session", "agent":"opencode", "status":"idle", "phase":"unknown"
        }))
        .unwrap();
        assert!(crate::provider_snapshot::apply_snapshot(
            &mut session,
            snapshots[0].clone()
        ));
        let first = session.clone();
        assert!(!crate::provider_snapshot::apply_snapshot(
            &mut session,
            snapshots[1].clone()
        ));
        assert_eq!(
            session, first,
            "repeated snapshot preserves all owner clocks/revisions/counters"
        );
        assert_eq!(session.status, "waiting");
        assert_eq!(session.phase, "approval");
        assert_eq!(session.turns.as_ref().unwrap().len(), 1);
        provider.close();
    }

    #[tokio::test]
    async fn client_wire_body_keeps_catalog_identity_and_variant() {
        let fixture = fixture();
        let endpoint = start_fake(fixture.clone()).await;
        let client = OpenCodeClient::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![PathBuf::from("/tmp")],
        }));
        let model = OpenCodeModelRef {
            provider_id: "task-handoff-model_entity_1".to_string(),
            model_id: "gpt-upstream".to_string(),
            variant: Some("high".to_string()),
        };
        client
            .create_session(
                "/tmp/workspace",
                Some(&model),
                permission_rules(None, Some(&["story_request_decision".to_string()]), &[]),
            )
            .await
            .expect("create");
        client
            .prompt_async(
                "s1",
                "/tmp/workspace",
                "m1",
                vec![json!({ "type": "text", "text": "hello" })],
                Some(&model),
                None,
            )
            .await
            .expect("prompt");
        let requests = fixture
            .requests
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let create = requests
            .iter()
            .find(|request| request.method == "POST" && request.path == "/session")
            .expect("create request");
        assert_eq!(
            create.body["model"]["providerID"],
            "task-handoff-model_entity_1"
        );
        assert_eq!(create.body["model"]["id"], "gpt-upstream");
        assert_eq!(create.body["model"]["variant"], "high");
        let rules = create.body["permission"]
            .as_array()
            .expect("permission rules");
        assert!(rules.iter().any(|rule| {
            rule["permission"] == "story_request_decision" && rule["action"] == "allow"
        }));
        assert!(rules
            .iter()
            .any(|rule| { rule["permission"] == "story_get_content" && rule["action"] == "deny" }));
        let prompt = requests
            .iter()
            .find(|request| request.method == "POST" && request.path == "/session/s1/prompt_async")
            .expect("prompt request");
        assert_eq!(prompt.body["messageID"], "m1");
        assert_eq!(
            prompt.body["model"]["providerID"],
            "task-handoff-model_entity_1"
        );
        assert_eq!(prompt.body["model"]["modelID"], "gpt-upstream");
        assert_eq!(prompt.body["model"]["variant"], "high");
        assert!(prompt
            .query
            .as_deref()
            .is_some_and(|query| query.contains("directory=%2Ftmp%2Fworkspace")));
    }

    #[tokio::test]
    async fn story_instructions_use_prompt_system_and_restore_from_the_private_snapshot() {
        let parity = story_context_parity();
        let appended_prompt = parity["appendedPrompt"].as_str().unwrap();
        let user_message = parity["userMessage"].as_str().unwrap();
        let root = tempfile::tempdir().expect("story instruction root");
        let workspace = root.path().join("workspace");
        std::fs::create_dir_all(&workspace).expect("workspace");
        let snapshot = root.path().join("opencode-story-instructions.json");
        let mut fixture = fixture();
        fixture.session["directory"] = json!(workspace.to_string_lossy());
        fixture.response["directory"] = json!(workspace.to_string_lossy());
        let endpoint = start_fake(fixture.clone()).await;
        let connections = Arc::new(TestConnection {
            endpoint,
            roots: vec![root.path().to_path_buf()],
        });
        let provider = OpenCodeSessionProvider::new(connections.clone());
        provider.set_story_instruction_snapshot_path(snapshot.clone());
        let created = provider
            .create_session(ProviderCreateInput {
                cwd: workspace.clone(),
                runtime_workspace_roots: vec![workspace.clone()],
                permission_mode: None,
                model_selection: None,
                reasoning_effort: None,
                story_agent_tools: None,
                appended_prompt: Some(appended_prompt.to_string()),
            })
            .await
            .expect("create Story OpenCode session");
        assert_eq!(created.provider_session_id, "s1");
        assert!(
            snapshot.is_file(),
            "the immutable instruction snapshot is persisted"
        );

        let session = opencode_session("s1", &workspace.to_string_lossy());
        provider
            .submit_message(
                &session,
                ProviderMessage {
                    message: user_message.to_string(),
                    attachments: Vec::new(),
                    references: Vec::new(),
                    permission_mode: None,
                    message_id: Some("m1".to_string()),
                    user_message_attachments: Vec::new(),
                    story_agent_tools: None,
                },
            )
            .await
            .expect("send with Story instructions");
        {
            let requests = fixture
                .requests
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let prompt = requests
                .iter()
                .find(|request| {
                    request.method == "POST" && request.path == "/session/s1/prompt_async"
                })
                .expect("prompt request");
            assert_eq!(
                prompt.body["system"],
                format!("{appended_prompt}\n\n{BRIEF_TOOL_UPDATES}")
            );
            assert_eq!(prompt.body["parts"][0]["text"], user_message);
            assert!(!prompt.body["parts"]
                .as_array()
                .expect("parts")
                .iter()
                .any(|part| part["text"]
                    .as_str()
                    .is_some_and(|text| text.contains(appended_prompt))));
        }
        provider.close();

        let restored = OpenCodeSessionProvider::new(connections);
        restored.set_story_instruction_snapshot_path(snapshot);
        restored.set_brief_tool_updates(false);
        restored
            .submit_message(
                &session,
                ProviderMessage {
                    message: "after restart".to_string(),
                    attachments: Vec::new(),
                    references: Vec::new(),
                    permission_mode: None,
                    message_id: Some("m2".to_string()),
                    user_message_attachments: Vec::new(),
                    story_agent_tools: None,
                },
            )
            .await
            .expect("send after restart");
        let requests = fixture
            .requests
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let prompts = requests
            .iter()
            .filter(|request| {
                request.method == "POST" && request.path == "/session/s1/prompt_async"
            })
            .collect::<Vec<_>>();
        assert_eq!(prompts.len(), 2);
        assert_eq!(prompts[1].body["system"], parity["appendedPrompt"]);
        assert_eq!(prompts[1].body["parts"][0]["text"], "after restart");
    }

    #[test]
    fn sse_parser_handles_lf_and_crlf_frames() {
        let mut buffer = b"data: one\n\ndata: two\r\n\r\npartial".to_vec();
        assert_eq!(next_sse_frame(&mut buffer).as_deref(), Some("data: one"));
        assert_eq!(next_sse_frame(&mut buffer).as_deref(), Some("data: two"));
        assert_eq!(buffer, b"partial");
    }

    #[test]
    fn default_title_detection_matches_opencode_timestamps() {
        assert!(is_default_opencode_session_title(
            "New session - 2026-11-02T00:00:00.000Z"
        ));
        assert!(!is_default_opencode_session_title("Manual title"));
        assert!(!is_default_opencode_session_title(
            "New session - 2026-11-02T00:00:00Z"
        ));
    }

    fn live_provider(
        projection: OpenCodeProjection,
    ) -> (
        Arc<OpenCodeSessionProvider>,
        broadcast::Receiver<ProviderEvent>,
    ) {
        let (events, _) = broadcast::channel(64);
        let (reconcile_tx, _reconcile_rx) = mpsc::unbounded_channel();
        let provider = Arc::new(OpenCodeSessionProvider {
            client: OpenCodeClient::new(Arc::new(TestConnection {
                endpoint: "http://127.0.0.1:1".to_string(),
                roots: vec![PathBuf::from("/tmp")],
            })),
            events,
            directories: RwLock::new(HashMap::from([("s1".to_string(), "/tmp".to_string())])),
            projections: RwLock::new(HashMap::from([("s1".to_string(), projection)])),
            pending_settings: RwLock::new(HashMap::new()),
            aux: RwLock::new(OpenCodeAuxState::default()),
            model_selection_projector: RwLock::new(None),
            model_selection_resolver: RwLock::new(None),
            conversation_attachment_resolver: RwLock::new(None),
            title_generator: RwLock::new(None),
            story_instructions: RwLock::new(HashMap::new()),
            brief_tool_updates: AtomicBool::new(true),
            story_instruction_snapshot_path: RwLock::new(None),
            closed_session_ids: RwLock::new(None),
            tracked_sessions: RwLock::new(None),
            reconcile_tx,
            closed: AtomicBool::new(false),
            event_source_started: AtomicBool::new(false),
            reconnect_attempt: AtomicU32::new(0),
            event_source: std::sync::Mutex::new(None),
            refresh_lock: tokio::sync::Mutex::new(()),
            self_ref: std::sync::Mutex::new(Weak::new()),
        });
        *provider
            .self_ref
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Arc::downgrade(&provider);
        let events = provider.events.subscribe();
        (provider, events)
    }

    fn running_projection() -> OpenCodeProjection {
        OpenCodeProjection {
            title: "OpenCode".to_string(),
            cwd: "/tmp".to_string(),
            lifecycle: "running".to_string(),
            phase: "responding".to_string(),
            active_turn_id: Some("u1".to_string()),
            message_turns: HashMap::from([
                ("u1".to_string(), "u1".to_string()),
                ("a1".to_string(), "u1".to_string()),
            ]),
            assistant_message_ids: HashSet::from(["a1".to_string()]),
            ..Default::default()
        }
    }

    fn live_event(event_type: &str, properties: Value) -> Value {
        json!({
            "directory": "/tmp",
            "payload": { "type": event_type, "properties": properties }
        })
    }

    fn drain_events(receiver: &mut broadcast::Receiver<ProviderEvent>) -> Vec<ProviderEvent> {
        let mut events = Vec::new();
        while let Ok(event) = receiver.try_recv() {
            events.push(event);
        }
        events
    }

    #[tokio::test]
    async fn retry_status_publishes_waiting_then_completed_activity() {
        let (provider, mut events) = live_provider(running_projection());
        provider
            .handle_global_event(live_event(
                "session.status",
                json!({
                    "sessionID": "s1",
                    "status": { "type": "retry", "message": "Provider is busy" }
                }),
            ))
            .await;

        let retry = drain_events(&mut events);
        assert!(retry.iter().any(|event| matches!(
            event,
            ProviderEvent::TimelineItem {
                item: AiSessionTimelineItem::Activity {
                    id,
                    activity_kind,
                    status: Some(AiSessionTimelineActivityStatus::Waiting),
                    summary: Some(summary),
                    ..
                }, ..
            } if id == "opencode_retry:u1" && activity_kind == "retry" && summary == "Provider is busy"
        )));
        assert!(retry.iter().any(|event| matches!(
            event,
            ProviderEvent::AdapterSnapshot { snapshot, .. }
                if snapshot.status == "running" && snapshot.phase == "thinking"
        )));

        provider
            .handle_global_event(live_event(
                "session.status",
                json!({ "sessionID": "s1", "status": { "type": "busy" } }),
            ))
            .await;
        let completed = drain_events(&mut events);
        assert!(completed.iter().any(|event| matches!(
            event,
            ProviderEvent::TimelineItem {
                item: AiSessionTimelineItem::Activity {
                    id,
                    status: Some(AiSessionTimelineActivityStatus::Completed),
                    ..
                }, ..
            } if id == "opencode_retry:u1"
        )));
    }

    #[tokio::test]
    async fn terminal_error_survives_busy_reconcile_until_a_new_user_message() {
        let (provider, mut events) = live_provider(running_projection());
        provider
            .handle_global_event(live_event(
                "session.error",
                json!({
                    "sessionID": "s1",
                    "error": {
                        "name": "APIError",
                        "data": { "message": "Provider failed", "isRetryable": false }
                    }
                }),
            ))
            .await;
        assert!(drain_events(&mut events).iter().any(|event| matches!(
            event,
            ProviderEvent::TurnCompleted { status: Some(status), error: Some(error), .. }
                if status == "failed" && error == "Provider failed"
        )));

        let session = json!({ "id": "s1", "directory": "/tmp", "title": "OpenCode" });
        let messages = json!([{
            "info": { "id": "u1", "sessionID": "s1", "role": "user", "time": { "created": 1 } },
            "parts": [{ "id": "user-text", "messageID": "u1", "type": "text", "text": "Run it" }]
        }]);
        for (status, lifecycle) in [
            (json!({ "type": "busy" }), "running"),
            (json!({ "type": "idle" }), "failed"),
        ] {
            let projection = project_session(OpenCodeProjectionInput {
                session: &session,
                status: &status,
                messages: messages.as_array().expect("messages"),
                permissions: &[],
                retry_activities: &[],
                terminal_error: Some("Provider failed"),
                model_selection_projector: None,
                conversation_attachment_resolver: None,
            });
            assert_eq!(projection.lifecycle, lifecycle);
            assert_eq!(projection.error.as_deref(), Some("Provider failed"));
        }

        provider
            .handle_global_event(live_event(
                "message.updated",
                json!({
                    "sessionID": "s1",
                    "info": { "id": "u2", "sessionID": "s1", "role": "user" }
                }),
            ))
            .await;
        assert!(!provider
            .aux
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .terminal_errors
            .contains_key("s1"));
    }

    #[tokio::test]
    async fn session_error_without_an_active_turn_projects_a_session_error() {
        let mut projection = running_projection();
        projection.active_turn_id = None;
        projection.lifecycle = "idle".to_string();
        let (provider, mut events) = live_provider(projection);

        provider
            .handle_global_event(live_event(
                "session.error",
                json!({
                    "sessionID": "s1",
                    "error": { "name": "APIError", "data": { "message": "Provider failed" } }
                }),
            ))
            .await;

        assert!(drain_events(&mut events).iter().any(|event| matches!(
            event,
            ProviderEvent::SessionError { provider_session_id, error }
                if provider_session_id == "s1" && error == "Provider failed"
        )));
        provider.close();
    }

    #[tokio::test]
    async fn pending_text_delta_is_replayed_before_part_identity_arrives() {
        let (provider, mut events) = live_provider(running_projection());
        provider
            .handle_global_event(live_event(
                "message.part.delta",
                json!({
                    "sessionID": "s1",
                    "messageID": "a1",
                    "partID": "p1",
                    "field": "text",
                    "delta": "first chunk"
                }),
            ))
            .await;
        assert!(drain_events(&mut events).is_empty());

        provider
            .handle_global_event(live_event(
                "message.part.updated",
                json!({
                    "sessionID": "s1",
                    "part": {
                        "id": "p1",
                        "sessionID": "s1",
                        "messageID": "a1",
                        "type": "text",
                        "text": ""
                    }
                }),
            ))
            .await;
        let replayed = drain_events(&mut events);
        assert!(replayed.iter().any(|event| matches!(
            event,
            ProviderEvent::AgentMessageDelta { turn_id, item_id, delta, .. }
                if turn_id == "u1" && item_id == "p1" && delta == "first chunk"
        )));
    }

    #[tokio::test]
    async fn tool_sse_publishes_timeline_without_reapplying_snapshot_activity() {
        let fixtures: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/opencode-projection-parity.json"
        ))
        .expect("fixtures");
        for fixture in fixtures["sessions"].as_array().expect("sessions") {
            if fixture["expected"]["currentTool"].is_null() {
                continue;
            }
            let part = &fixture["input"]["messages"][1]["parts"][0];
            let (provider, mut events) = live_provider(running_projection());
            provider
                .handle_global_event(live_event(
                    "message.part.updated",
                    json!({ "sessionID": "s1", "part": part }),
                ))
                .await;
            let emitted = drain_events(&mut events);
            assert_eq!(emitted.len(), 1);
            match &emitted[0] {
                ProviderEvent::TimelineItem { item, .. } => assert_eq!(
                    item,
                    &project_part(part, "u1").unwrap(),
                    "{}",
                    fixture["name"]
                ),
                other => panic!("tool SSE must publish Timeline only: {other:?}"),
            }
            assert_eq!(
                project_current_tool(part).as_ref(),
                Some(&fixture["expected"]["currentTool"])
            );
        }
    }

    #[test]
    fn pending_part_deltas_share_the_node_utf16_budget_across_chunks() {
        let (provider, _events) = live_provider(running_projection());
        let first = "中".repeat(400_000);
        let second = "😀".repeat(300_001);
        for delta in [&first, &second] {
            provider.buffer_pending_part_delta(
                "s1",
                json!({
                    "messageID": "a1", "partID": "p1", "field": "text", "delta": delta
                })
                .as_object()
                .expect("delta"),
            );
        }
        let aux = provider.aux.read().expect("aux");
        let pending = &aux.pending_part_deltas["s1"][0];
        assert_eq!(pending.size, 1_000_000);
        assert_eq!(pending.chunks, vec![first, "😀".repeat(300_000)]);
    }

    #[test]
    fn live_part_deltas_are_not_subject_to_the_pending_replay_budget() {
        let mut projection = running_projection();
        projection.part_turns.insert(
            "p1".to_string(),
            ("u1".to_string(), "a1".to_string(), "text".to_string()),
        );
        let (provider, mut events) = live_provider(projection);
        let expected = "x".repeat(1_000_001);
        assert!(provider.publish_part_delta(
            "s1",
            json!({
                "messageID": "a1", "partID": "p1", "field": "text", "delta": expected
            })
            .as_object()
            .expect("delta")
        ));
        let emitted = drain_events(&mut events);
        assert!(
            matches!(&emitted[0], ProviderEvent::AgentMessageDelta { delta, .. } if delta == &expected)
        );
    }

    #[test]
    fn file_change_output_caps_structured_patch_metadata() {
        let state = json!({"metadata": {"files": [{"filePath": "main.rs", "diff": "+中".repeat(9000)}]}, "output": "done"});
        let AiSessionTimelineItem::Activity {
            input: Some(input),
            output: Some(output),
            output_truncated: true,
            ..
        } = project_tool("edit-1", "turn-1", "apply_patch", state.as_object())
        else {
            panic!("expected bounded file change");
        };
        assert_eq!(output, "done");
        assert!((32_765..=32_768).contains(&input.len()));
        assert_eq!(
            serde_json::from_str::<Value>(&input).unwrap()[0]["filePath"],
            "main.rs"
        );
    }

    #[tokio::test]
    async fn stale_snapshot_does_not_reopen_truncated_reasoning_output() {
        let mut stale = running_projection();
        stale
            .part_turns
            .insert("r1".into(), ("u1".into(), "a1".into(), "reasoning".into()));
        stale
            .reasoning_outputs
            .insert("r1".into(), Default::default());
        stale.timeline.push(
            project_part(&json!({"id": "r1", "type": "reasoning", "text": ""}), "u1").unwrap(),
        );
        let mut live = stale.clone();
        live.reasoning_outputs
            .get_mut("r1")
            .unwrap()
            .append(&"a".repeat(1_000_001));
        reconcile_reasoning(&mut stale, &live);
        assert!(
            matches!(stale.timeline.last(), Some(AiSessionTimelineItem::Activity {
            output: Some(output), output_truncated: true, ..
        }) if output == &"a".repeat(1_000_000))
        );
        let (provider, mut events) = live_provider(stale);
        provider.emit_part_delta("s1", "u1", "r1", "reasoning", &"b".repeat(1024));
        assert!(drain_events(&mut events).is_empty());
    }

    #[tokio::test]
    async fn reasoning_output_is_replaced_once_on_overflow() {
        let mut projection = running_projection();
        projection
            .part_turns
            .insert("r1".into(), ("u1".into(), "a1".into(), "reasoning".into()));
        projection.reasoning_outputs.insert(
            "r1".into(),
            crate::timeline::ActivityOutputStream::new(&"a".repeat(999_998)),
        );
        let (provider, mut events) = live_provider(projection);
        for delta in ["🙂", "b", "more"] {
            provider.emit_part_delta("s1", "u1", "r1", "reasoning", delta);
        }
        let events = drain_events(&mut events);
        let [ProviderEvent::TimelineItemDelta { delta, .. }, ProviderEvent::TimelineItem {
            item:
                AiSessionTimelineItem::Activity {
                    output: Some(output),
                    output_truncated: true,
                    ..
                },
            ..
        }] = events.as_slice()
        else {
            panic!("expected one delta and one truncated replacement");
        };
        assert_eq!(delta, "🙂");
        assert_eq!(output, &format!("{}🙂", "a".repeat(999_998)));
    }

    #[tokio::test]
    async fn reasoning_part_delta_uses_timeline_output_channel() {
        let mut projection = running_projection();
        projection.part_turns.insert(
            "r1".to_string(),
            ("u1".to_string(), "a1".to_string(), "reasoning".to_string()),
        );
        let (provider, mut events) = live_provider(projection);
        provider
            .handle_global_event(live_event(
                "message.part.delta",
                json!({
                    "sessionID": "s1",
                    "messageID": "a1",
                    "partID": "r1",
                    "field": "text",
                    "delta": "thinking"
                }),
            ))
            .await;
        assert!(drain_events(&mut events).iter().any(|event| matches!(
            event,
            ProviderEvent::TimelineItemDelta { turn_id, item_id, field, delta, .. }
                if turn_id == "u1" && item_id == "r1" && field == "output" && delta == "thinking"
        )));
    }

    #[tokio::test]
    async fn manual_rename_cancels_a_pending_title_generation() {
        let (provider, _events) = live_provider(running_projection());
        {
            let mut aux = provider
                .aux
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            aux.armed_title_sessions.insert("s1".to_string());
            aux.title_generations.insert("s1".to_string(), 4);
        }
        provider
            .handle_global_event(live_event(
                "session.updated",
                json!({
                    "sessionID": "s1",
                    "info": {
                        "id": "s1",
                        "sessionID": "s1",
                        "title": "Manual title"
                    }
                }),
            ))
            .await;
        let aux = provider
            .aux
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert!(!aux.armed_title_sessions.contains("s1"));
        assert!(aux.attempted_title_sessions.contains("s1"));
        assert_eq!(aux.title_generations.get("s1"), Some(&5));
    }

    #[tokio::test]
    async fn global_discovery_falls_back_to_project_listing() {
        let root = std::env::temp_dir().join(format!(
            "opencode-discovery-fallback-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&root).expect("discovery root");
        let mut fixture = fixture();
        fixture.session["directory"] = json!(root.to_string_lossy());
        fixture.project_sessions = vec![fixture.session.clone()];
        fixture.global_discovery_fails = true;
        let endpoint = start_fake(fixture.clone()).await;
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![root.clone()],
        }));
        let mut events = provider.subscribe_events().expect("events");

        provider.refresh().await.expect("refresh");

        let discovered = drain_events(&mut events).into_iter().any(|event| {
            matches!(event, ProviderEvent::ThreadDiscovered { provider_session_id, .. } if provider_session_id == "s1")
        });
        assert!(discovered);
        let requests = fixture
            .requests
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert!(requests.iter().any(|request| {
            request.method == "GET"
                && request.path == "/session"
                && request
                    .query
                    .as_deref()
                    .is_some_and(|query| query.contains("scope=project"))
        }));
        drop(requests);
        provider.close();
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn closed_provider_sessions_are_not_rediscovered() {
        let root =
            std::env::temp_dir().join(format!("opencode-closed-discovery-{}", std::process::id()));
        std::fs::create_dir_all(&root).expect("discovery root");
        let mut fixture = fixture();
        fixture.session["directory"] = json!(root.to_string_lossy());
        fixture.global_sessions = vec![fixture.session.clone()];
        let endpoint = start_fake(fixture.clone()).await;
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![root.clone()],
        }));
        provider.set_closed_session_ids(Arc::new(|| HashSet::from(["s1".to_string()])));
        let mut events = provider.subscribe_events().expect("events");

        provider.refresh().await.expect("refresh");

        assert!(!drain_events(&mut events).into_iter().any(|event| {
            matches!(event, ProviderEvent::ThreadDiscovered { provider_session_id, .. } if provider_session_id == "s1")
        }));
        provider.close();
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn discovery_converges_a_tracked_session_that_became_archived() {
        let root = std::env::temp_dir().join(format!(
            "opencode-archived-reconcile-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&root).expect("discovery root");
        let mut fixture = fixture();
        fixture.session["directory"] = json!(root.to_string_lossy());
        fixture.session["time"]["archived"] = json!(1_760_000_000_000_f64);
        let endpoint = start_fake(fixture).await;
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![root.clone()],
        }));
        provider
            .directories
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert("s1".to_string(), root.to_string_lossy().to_string());
        provider
            .projections
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert("s1".to_string(), running_projection());
        let mut events = provider.subscribe_events().expect("events");

        provider.refresh().await.expect("refresh");

        assert!(drain_events(&mut events).into_iter().any(|event| matches!(
            event,
            ProviderEvent::ProviderSessionLifecycle { provider_session_id, disposition }
                if provider_session_id == "s1" && disposition == "closed"
        )));
        assert!(!provider
            .projections
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .contains_key("s1"));
        provider.close();
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn archived_and_deleted_events_publish_provider_lifecycle() {
        let (provider, mut events) = live_provider(running_projection());
        provider
            .handle_global_event(live_event(
                "session.updated",
                json!({
                    "sessionID": "s1",
                    "info": {
                        "id": "s1",
                        "sessionID": "s1",
                        "time": { "archived": 1_760_000_000_000_f64 }
                    }
                }),
            ))
            .await;
        assert!(drain_events(&mut events).into_iter().any(|event| matches!(
            event,
            ProviderEvent::ProviderSessionLifecycle { provider_session_id, disposition }
                if provider_session_id == "s1" && disposition == "closed"
        )));

        let (provider, mut events) = live_provider(running_projection());
        provider
            .handle_global_event(live_event(
                "session.deleted",
                json!({ "sessionID": "s1", "info": { "id": "s1", "sessionID": "s1" } }),
            ))
            .await;
        assert!(drain_events(&mut events).into_iter().any(|event| matches!(
            event,
            ProviderEvent::ProviderSessionLifecycle { provider_session_id, disposition }
                if provider_session_id == "s1" && disposition == "cleared"
        )));
    }

    #[test]
    fn latest_user_turn_fork_boundary_omits_message_id() {
        let messages = vec![
            json!({ "info": { "id": "u1", "role": "user", "time": { "created": 1 } } }),
            json!({ "info": { "id": "a1", "role": "assistant", "parentID": "u1", "time": { "created": 2 } } }),
            json!({ "info": { "id": "u2", "role": "user", "time": { "created": 3 } } }),
        ];
        assert_eq!(
            next_user_message_id(&messages, "u2"),
            Some(None),
            "the latest user turn has no next boundary and must fork without messageID"
        );
        assert_eq!(
            next_user_message_id(&messages, "u1"),
            Some(Some("u2".into()))
        );
        assert_eq!(next_user_message_id(&messages, "missing"), None);
    }

    #[test]
    fn archived_detection_matches_open_code_numeric_timestamp() {
        assert!(session_archived(&json!({ "time": { "archived": 1 } })));
        assert!(!session_archived(&json!({ "time": { "archived": null } })));
        assert!(!session_archived(&json!({ "time": { "archived": "1" } })));
    }

    fn opencode_session(provider_session_id: &str, cwd: &str) -> AiSession {
        serde_json::from_value(json!({
            "id": "ses_0000000000001",
            "agent": "opencode",
            "creationSource": "ai-session",
            "providerSessionId": provider_session_id,
            "cwd": cwd,
            "status": "idle"
        }))
        .expect("OpenCode session fixture")
    }

    #[tokio::test]
    async fn attachment_only_opencode_prompts_omit_the_empty_text_part() {
        let root = tempfile::tempdir().expect("attachment root");
        let image_path = root.path().join("screen.png");
        std::fs::write(&image_path, b"png").expect("image attachment");
        let session = opencode_session("ses_attachment_only", &root.path().to_string_lossy());
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint: "http://127.0.0.1".to_string(),
            roots: vec![root.path().to_path_buf()],
        }));
        let input = ProviderMessage {
            message: String::new(),
            attachments: vec![ProviderAttachment {
                meta: AiSessionMessageAttachmentMeta {
                    id: "image_attachment".to_string(),
                    kind: AiSessionAttachmentKind::Image,
                    name: "screen.png".to_string(),
                    mime: "image/png".to_string(),
                    size: 3,
                    source_type: AiSessionMessageAttachmentSourceType::RuntimePath,
                },
                path: image_path.clone(),
                source: ProviderAttachmentSource::RuntimePath,
                runtime_path: Some(image_path),
            }],
            references: Vec::new(),
            permission_mode: None,
            message_id: Some("msg_attachment_only".to_string()),
            user_message_attachments: Vec::new(),
            story_agent_tools: None,
        };

        let references = resolve_references(&session, &input.references, true).unwrap();
        let parts = provider
            .prompt_parts(&session, &input, &references)
            .await
            .expect("attachment-only parts");
        assert_eq!(parts.len(), 1);
        assert_eq!(parts[0]["type"], "file");
        assert_eq!(parts[0]["mime"], "image/png");
    }

    fn query_parameter(query: &Option<String>, name: &str) -> Option<String> {
        Url::parse(&format!("http://localhost/?{}", query.as_deref()?))
            .ok()?
            .query_pairs()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    }

    #[tokio::test]
    async fn tracked_sessions_outside_discovery_roots_receive_events_and_refresh() {
        let root = tempfile::tempdir().expect("discovery root");
        let other = tempfile::tempdir().expect("explicit cwd");
        let directory = other.path().to_string_lossy().to_string();
        let mut fixture = fixture();
        fixture.session["directory"] = json!(directory);
        let mut external = fixture.session.clone();
        external["id"] = json!("external");
        fixture.global_sessions = vec![fixture.session.clone(), external];
        let endpoint = start_fake(fixture).await;
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![root.path().to_path_buf()],
        }));
        let tracked_cwd = directory.clone();
        provider.set_tracked_sessions(Arc::new(move || {
            vec![OpenCodeTrackedSession {
                provider_session_id: "s1".to_string(),
                cwd: tracked_cwd.clone(),
            }]
        }));
        let mut events = provider.subscribe_events().expect("events");
        provider.refresh().await.expect("refresh");
        assert!(drain_events(&mut events).iter().any(|event| matches!(
            event, ProviderEvent::ThreadDiscovered { provider_session_id, .. } if provider_session_id == "s1"
        )));
        for (id, cwd) in [
            ("s1", directory.as_str()),
            ("external", directory.as_str()),
            ("s1", "/unrelated"),
        ] {
            let mut event = live_event(
                "session.status",
                json!({"sessionID": id, "status": {"type": "retry", "message": "Retrying"}}),
            );
            event["directory"] = json!(cwd);
            provider.handle_global_event(event).await;
        }
        assert!(drain_events(&mut events).iter().any(|event| matches!(
            event, ProviderEvent::TimelineItem { provider_session_id, .. } if provider_session_id == "s1"
        )));
        let directories = provider.directories.read().unwrap();
        assert_eq!(directories.get("s1"), Some(&directory));
        assert!(!directories.contains_key("external"));
        drop(directories);
        assert!(provider.projection_for_provider("s1").is_some());
        provider.close();
    }

    #[tokio::test]
    async fn discovery_reconciles_a_tracked_session_absent_from_the_global_list() {
        let root = tempfile::tempdir().expect("discovery root");
        let mut fixture = fixture();
        fixture.session["directory"] = json!(root.path().to_string_lossy());
        fixture.session["time"]["archived"] = json!(1_760_000_000_000_f64);
        let endpoint = start_fake(fixture).await;
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![],
        }));
        let tracked_cwd = root.path().to_string_lossy().to_string();
        provider.set_tracked_sessions(Arc::new(move || {
            vec![OpenCodeTrackedSession {
                provider_session_id: "s1".to_string(),
                cwd: tracked_cwd.clone(),
            }]
        }));
        let mut events = provider.subscribe_events().expect("events");

        provider.refresh().await.expect("refresh");

        assert!(drain_events(&mut events).into_iter().any(|event| matches!(
            event,
            ProviderEvent::ProviderSessionLifecycle { provider_session_id, disposition }
                if provider_session_id == "s1" && disposition == "closed"
        )));
        provider.close();
    }

    #[tokio::test]
    async fn closed_sessions_cannot_be_readopted_by_event_reconciliation() {
        let root = tempfile::tempdir().expect("discovery root");
        let mut fixture = fixture();
        fixture.session["directory"] = json!(root.path().to_string_lossy());
        let endpoint = start_fake(fixture).await;
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![root.path().to_path_buf()],
        }));
        provider.set_closed_session_ids(Arc::new(|| HashSet::from(["s1".to_string()])));
        let mut events = provider.subscribe_events().expect("events");

        provider
            .reconcile_and_emit("s1", &root.path().to_string_lossy())
            .await
            .expect("closed reconcile");
        assert!(!drain_events(&mut events).into_iter().any(|event| matches!(
            event,
            ProviderEvent::ThreadDiscovered { provider_session_id, .. }
                if provider_session_id == "s1"
        )));

        provider.set_tracked_sessions(Arc::new(|| {
            vec![OpenCodeTrackedSession {
                provider_session_id: "s1".to_string(),
                cwd: "/tmp/workspace".to_string(),
            }]
        }));
        provider
            .reconcile_and_emit("s1", &root.path().to_string_lossy())
            .await
            .expect("tracked reconcile");
        assert!(drain_events(&mut events).into_iter().any(|event| matches!(
            event,
            ProviderEvent::ThreadDiscovered { provider_session_id, .. }
                if provider_session_id == "s1"
        )));
        provider.close();
    }

    #[tokio::test]
    async fn fork_uses_the_source_transcript_and_applies_story_tool_permissions() {
        let root = tempfile::tempdir().expect("fork root");
        let source_directory = root.path().join("source");
        let target_directory = root.path().join("target");
        let mut fixture = fixture();
        fixture.session["directory"] = json!(source_directory.to_string_lossy());
        fixture.session["permission"] = json!([
            { "permission": "bash", "pattern": "*", "action": "ask" }
        ]);
        fixture.response = json!({
            "id": "forked",
            "directory": target_directory.to_string_lossy(),
            "title": "OpenCode fixture",
            "time": { "created": 1, "updated": 10 }
        });
        let endpoint = start_fake(fixture.clone()).await;
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![root.path().to_path_buf()],
        }));
        let mut source = opencode_session("s1", &source_directory.to_string_lossy());
        source.title = Some("Source title".to_string());
        let enabled_tool = AI_SESSION_AGENT_TOOL_NAMES[0].to_string();

        let created = provider
            .fork_session(
                &source,
                ProviderForkInput {
                    through_turn_id: Some("u1".to_string()),
                    cwd: Some(target_directory.clone()),
                    story_agent_tools: Some(vec![enabled_tool.clone()]),
                },
            )
            .await
            .expect("fork");

        assert_eq!(created.provider_session_id, "forked");
        let requests = fixture
            .requests
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let messages = requests
            .iter()
            .find(|request| request.method == "GET" && request.path == "/session/s1/message")
            .expect("source message request");
        assert_eq!(
            query_parameter(&messages.query, "directory"),
            Some(source_directory.to_string_lossy().to_string())
        );
        let fork = requests
            .iter()
            .find(|request| request.method == "POST" && request.path == "/session/s1/fork")
            .expect("fork request");
        assert_eq!(
            query_parameter(&fork.query, "directory"),
            Some(target_directory.to_string_lossy().to_string())
        );
        assert_eq!(
            fork.body,
            json!({}),
            "a latest-turn fork must omit messageID"
        );
        let permission = requests
            .iter()
            .find(|request| {
                request.method == "PATCH"
                    && request.path == "/session/forked"
                    && request.body.get("permission").is_some()
            })
            .expect("fork permission request");
        let title = requests
            .iter()
            .find(|request| {
                request.method == "PATCH"
                    && request.path == "/session/forked"
                    && request.body.get("title").is_some()
            })
            .expect("fork title request");
        assert_eq!(title.body["title"], "Source title");
        let rules = permission.body["permission"]
            .as_array()
            .expect("permission rules");
        assert!(rules.iter().any(|rule| rule["permission"] == "bash"));
        assert!(rules.iter().any(|rule| {
            rule["permission"] == enabled_tool.as_str() && rule["action"] == "allow"
        }));
        drop(requests);
        provider.close();
    }

    #[tokio::test]
    async fn resume_reapplies_story_tool_permissions() {
        let root = tempfile::tempdir().expect("resume root");
        let mut fixture = fixture();
        fixture.session["directory"] = json!(root.path().to_string_lossy());
        fixture.session["permission"] = json!([
            { "permission": "bash", "pattern": "*", "action": "ask" }
        ]);
        let endpoint = start_fake(fixture.clone()).await;
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![root.path().to_path_buf()],
        }));
        provider
            .directories
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert("s1".to_string(), root.path().to_string_lossy().to_string());
        let session = opencode_session("s1", &root.path().to_string_lossy());
        let enabled_tool = AI_SESSION_AGENT_TOOL_NAMES[0].to_string();

        provider
            .resume_session_with_story_tools(&session, Some(vec![enabled_tool.clone()]))
            .await
            .expect("resume");

        let requests = fixture
            .requests
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let permission = requests
            .iter()
            .find(|request| request.method == "PATCH" && request.path == "/session/s1")
            .expect("resume permission request");
        let rules = permission.body["permission"]
            .as_array()
            .expect("permission rules");
        assert!(rules.iter().any(|rule| rule["permission"] == "bash"));
        assert!(rules.iter().any(|rule| {
            rule["permission"] == enabled_tool.as_str() && rule["action"] == "allow"
        }));
        drop(requests);
        provider.close();
    }

    #[tokio::test]
    async fn deleting_an_already_absent_provider_session_propagates_like_node() {
        let root = tempfile::tempdir().expect("delete root");
        let mut fixture = fixture();
        fixture.delete_missing = true;
        let endpoint = start_fake(fixture).await;
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![root.path().to_path_buf()],
        }));
        provider
            .directories
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert("s1".to_string(), root.path().to_string_lossy().to_string());
        provider
            .projections
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert("s1".to_string(), running_projection());

        let error = provider
            .delete_session("s1")
            .await
            .expect_err("missing provider session propagates");
        assert_eq!(error.status_code, 404);

        assert!(provider
            .projections
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .contains_key("s1"));
        provider.close();
    }

    #[tokio::test]
    async fn event_stream_disconnect_publishes_connection_loss() {
        let root = tempfile::tempdir().expect("event stream root");
        let endpoint = start_fake(fixture()).await;
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![root.path().to_path_buf()],
        }));
        let mut events = provider.subscribe_events().expect("events");

        provider.ensure_ready().await.expect("ready");

        let mut saw_connected = false;
        let mut saw_disconnected = false;
        for _ in 0..4 {
            let event = tokio::time::timeout(std::time::Duration::from_secs(1), events.recv())
                .await
                .expect("provider event")
                .expect("provider event channel");
            match event {
                ProviderEvent::ConnectionChanged { connected: true } => saw_connected = true,
                ProviderEvent::ConnectionChanged { connected: false } => {
                    saw_disconnected = true;
                    break;
                }
                _ => {}
            }
        }
        assert!(saw_connected);
        assert!(saw_disconnected);
        provider.close();
    }

    #[tokio::test]
    async fn manual_rename_cancels_title_generation_at_the_provider_boundary() {
        let root = tempfile::tempdir().expect("rename root");
        let mut fixture = fixture();
        fixture.session["directory"] = json!(root.path().to_string_lossy());
        fixture.global_sessions = vec![fixture.session.clone()];
        fixture.response = json!({
            "id": "s1",
            "directory": root.path().to_string_lossy(),
            "title": "Manual title",
            "time": { "created": 1, "updated": 10 }
        });
        let endpoint = start_fake(fixture).await;
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![root.path().to_path_buf()],
        }));
        provider.arm_title_generation("s1");
        let session = opencode_session("s1", &root.path().to_string_lossy());

        let error = provider
            .rename_session(&session, "Manual title")
            .await
            .expect_err("reconcile must confirm the title");
        assert_eq!(error.code, "AI_SESSION_RENAME_NOT_CONFIRMED");

        let aux = provider
            .aux
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert!(!aux.armed_title_sessions.contains("s1"));
        assert!(aux.attempted_title_sessions.contains("s1"));
        drop(aux);
        provider.close();
    }

    #[derive(Debug, Clone)]
    enum ScriptedEventBody {
        Complete(String),
        Hanging(String),
        Chunks(Vec<Vec<u8>>),
    }

    #[derive(Clone)]
    struct ScriptedOpenCode {
        event_bodies: Arc<StdMutex<VecDeque<ScriptedEventBody>>>,
        event_connections: Arc<AtomicUsize>,
        event_connections_tx: mpsc::UnboundedSender<usize>,
        discovery_tx: mpsc::UnboundedSender<()>,
        slow_started_tx: mpsc::UnboundedSender<()>,
    }

    async fn scripted_opencode(
        State(state): State<ScriptedOpenCode>,
        request: axum::extract::Request,
    ) -> Response {
        let path = request.uri().path().to_string();
        if path == "/global/health" {
            return Json(json!({ "healthy": true, "version": "1.0.0-test" })).into_response();
        }
        if path == "/global/event" {
            let connection = state.event_connections.fetch_add(1, Ordering::SeqCst) + 1;
            let _ = state.event_connections_tx.send(connection);
            let body = state
                .event_bodies
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .pop_front()
                .unwrap_or_else(|| {
                    ScriptedEventBody::Complete(
                        "data: {\"payload\":{\"type\":\"sync\",\"properties\":{}}}\n\n".to_string(),
                    )
                });
            let headers = [(axum::http::header::CONTENT_TYPE, "text/event-stream")];
            return match body {
                ScriptedEventBody::Complete(frame) => (headers, frame).into_response(),
                ScriptedEventBody::Chunks(chunks) => {
                    let stream = futures_util::stream::iter(chunks).then(|chunk| async move {
                        tokio::time::sleep(Duration::from_millis(1)).await;
                        Ok::<_, Infallible>(chunk)
                    });
                    (headers, Body::from_stream(stream)).into_response()
                }
                ScriptedEventBody::Hanging(frame) => {
                    let stream = futures_util::stream::once(async move {
                        Ok::<_, Infallible>(frame.into_bytes())
                    })
                    .chain(futures_util::stream::pending());
                    (headers, Body::from_stream(stream)).into_response()
                }
            };
        }
        if path == "/experimental/session" {
            let _ = state.discovery_tx.send(());
            return Json(json!({ "data": [], "nextCursor": Value::Null })).into_response();
        }
        if path == "/session" {
            return Json(json!([])).into_response();
        }
        if path == "/slow" {
            let _ = state.slow_started_tx.send(());
            tokio::time::sleep(Duration::from_secs(60)).await;
            return Json(Value::Null).into_response();
        }
        if let Some(status) = path
            .strip_prefix("/http/")
            .and_then(|value| value.parse::<u16>().ok())
        {
            return (
                StatusCode::from_u16(status).expect("test status"),
                format!("OpenCode HTTP {status}"),
            )
                .into_response();
        }
        (StatusCode::NOT_FOUND, path).into_response()
    }

    async fn start_scripted(state: ScriptedOpenCode) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("listener");
        let address = listener.local_addr().expect("listener address");
        let app = Router::new()
            .fallback(any(scripted_opencode))
            .with_state(state);
        tokio::spawn(async move {
            axum::serve(listener, app)
                .await
                .expect("scripted OpenCode server");
        });
        format!("http://{address}")
    }

    fn scripted_open_code() -> (
        ScriptedOpenCode,
        mpsc::UnboundedReceiver<usize>,
        mpsc::UnboundedReceiver<()>,
        mpsc::UnboundedReceiver<()>,
    ) {
        let (event_connections_tx, event_connections_rx) = mpsc::unbounded_channel();
        let (discovery_tx, discovery_rx) = mpsc::unbounded_channel();
        let (slow_started_tx, slow_started_rx) = mpsc::unbounded_channel();
        (
            ScriptedOpenCode {
                event_bodies: Arc::new(StdMutex::new(VecDeque::new())),
                event_connections: Arc::new(AtomicUsize::new(0)),
                event_connections_tx,
                discovery_tx,
                slow_started_tx,
            },
            event_connections_rx,
            discovery_rx,
            slow_started_rx,
        )
    }

    #[tokio::test]
    async fn sse_event_stream_is_not_cut_off_by_the_request_timeout() {
        let (state, mut connections, _discovery, _slow) = scripted_open_code();
        state
            .event_bodies
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push_back(ScriptedEventBody::Hanging(
                "data: {\"payload\":{\"type\":\"sync\",\"properties\":{}}}\n\n".to_string(),
            ));
        let endpoint = start_scripted(state.clone()).await;
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![PathBuf::from("/tmp")],
        }));
        let mut events = provider.subscribe_events().expect("events");

        provider.start_event_stream();
        tokio::time::timeout(Duration::from_secs(2), connections.recv())
            .await
            .expect("event connection")
            .expect("connection notice");

        tokio::time::sleep(Duration::from_millis(16_250)).await;
        for _ in 0..64 {
            tokio::task::yield_now().await;
        }

        assert_eq!(state.event_connections.load(Ordering::SeqCst), 1);
        assert!(!drain_events(&mut events)
            .iter()
            .any(|event| matches!(event, ProviderEvent::ConnectionChanged { connected: false })));
        provider.close();
    }

    #[tokio::test]
    async fn valid_sse_event_resets_reconnect_attempt_to_the_base_delay() {
        let (provider, _events) = live_provider(running_projection());
        provider.reconnect_attempt.store(7, Ordering::Release);

        provider
            .handle_global_event(json!({
                "payload": { "type": "sync", "properties": {} }
            }))
            .await;

        assert_eq!(provider.reconnect_attempt.load(Ordering::Acquire), 0);
        assert_eq!(opencode_reconnect_delay(0), OPENCODE_RECONNECT_BASE);
    }

    #[tokio::test]
    async fn malformed_sse_frame_reconnects_and_server_connected_refreshes_discovery() {
        let (state, mut connections, mut discovery, _slow) = scripted_open_code();
        {
            let mut bodies = state
                .event_bodies
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            bodies.push_back(ScriptedEventBody::Hanging(
                "data: {not-json}\n\n".to_string(),
            ));
            bodies.push_back(ScriptedEventBody::Hanging(
                "data: {\"payload\":{\"type\":\"server.connected\",\"properties\":{}}}\n\n"
                    .to_string(),
            ));
        }
        let endpoint = start_scripted(state).await;
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![PathBuf::from("/tmp")],
        }));

        provider.start_event_stream();
        tokio::time::timeout(Duration::from_secs(2), connections.recv())
            .await
            .expect("first event connection")
            .expect("first connection notice");
        tokio::time::timeout(Duration::from_secs(2), connections.recv())
            .await
            .expect("reconnected event stream")
            .expect("second connection notice");
        tokio::time::timeout(Duration::from_secs(2), discovery.recv())
            .await
            .expect("authoritative discovery refresh")
            .expect("discovery notice");
        provider.close();
    }

    #[tokio::test]
    async fn normal_sse_eof_is_returned_separately_from_a_stream_failure() {
        let (state, _connections, _discovery, _slow) = scripted_open_code();
        state
            .event_bodies
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push_back(ScriptedEventBody::Complete(String::new()));
        let endpoint = start_scripted(state).await;
        let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![PathBuf::from("/tmp")],
        }));

        provider
            .consume_events()
            .await
            .expect("normal EOF is not a stream failure");
    }

    #[tokio::test]
    async fn sse_network_chunks_preserve_unicode_and_the_initial_bom() {
        for prefix in ["", "\u{feff}"] {
            let expected = "你好😀 e\u{301}";
            let frame = format!(
                "{prefix}data: {}\r\n\r\n",
                live_event(
                    "message.part.delta",
                    json!({
                        "sessionID": "s1", "messageID": "a1", "partID": "p1", "field": "text", "delta": expected
                    })
                )
            );
            let (state, _connections, _discovery, _slow) = scripted_open_code();
            state
                .event_bodies
                .lock()
                .expect("bodies")
                .push_back(ScriptedEventBody::Chunks(
                    frame.bytes().map(|byte| vec![byte]).collect(),
                ));
            let endpoint = start_scripted(state).await;
            let provider = OpenCodeSessionProvider::new(Arc::new(TestConnection {
                endpoint,
                roots: vec![PathBuf::from("/tmp")],
            }));
            let mut projection = running_projection();
            projection.part_turns.insert(
                "p1".to_string(),
                ("u1".to_string(), "a1".to_string(), "text".to_string()),
            );
            provider
                .projections
                .write()
                .expect("projections")
                .insert("s1".to_string(), projection);
            let mut events = provider.subscribe_events().expect("events");
            tokio::time::timeout(Duration::from_secs(5), provider.consume_events())
                .await
                .expect("SSE timeout")
                .expect("SSE EOF");
            assert!(
                drain_events(&mut events).iter().any(|event| matches!(event,
                    ProviderEvent::AgentMessageDelta { delta, .. } if delta == expected
                )),
                "SSE corrupted or lost a Unicode delta with prefix {prefix:?}"
            );
            provider.close();
        }
    }

    #[tokio::test]
    async fn opencode_http_errors_keep_their_status_with_the_route_fallback_code() {
        let (state, _connections, _discovery, _slow) = scripted_open_code();
        let endpoint = start_scripted(state).await;
        let client = OpenCodeClient::new(Arc::new(TestConnection {
            endpoint,
            roots: vec![PathBuf::from("/tmp")],
        }));

        for status in [401_u16, 403, 404, 500] {
            let error = client
                .request(Method::GET, &format!("/http/{status}"), None, &[], None)
                .await
                .expect_err("provider HTTP error");
            assert_eq!(error.code, "AI_SESSION_CONTROL_FAILED");
            assert_eq!(error.status_code, status);
            assert_ne!(error.code, "AI_SESSION_NOT_FOUND");
        }
    }

    #[tokio::test]
    async fn opencode_request_timeout_uses_the_route_fallback_error() {
        let (state, _connections, _discovery, mut slow_started) = scripted_open_code();
        let endpoint = start_scripted(state).await;
        let client = OpenCodeClient {
            connections: Arc::new(TestConnection {
                endpoint,
                roots: vec![PathBuf::from("/tmp")],
            }),
            http: Client::builder()
                .timeout(Duration::from_millis(50))
                .build()
                .expect("test HTTP client"),
            event_http: Client::builder().build().expect("test event stream client"),
        };
        let request =
            tokio::spawn(
                async move { client.request(Method::GET, "/slow", None, &[], None).await },
            );

        tokio::time::timeout(Duration::from_secs(2), slow_started.recv())
            .await
            .expect("slow request started")
            .expect("slow request notice");
        let error = tokio::time::timeout(Duration::from_secs(2), request)
            .await
            .expect("request timeout completed")
            .expect("request task")
            .expect_err("request timeout");
        assert_eq!(error.code, "AI_SESSION_CONTROL_FAILED");
        assert_eq!(error.status_code, 400);
        assert!(!error.message.is_empty());
    }

    #[test]
    fn sse_global_event_schema_matches_the_node_contract() {
        let normalized =
            parse_global_event("{\"payload\":{\"type\":\" sync \"}}").expect("normalized event");
        assert_eq!(normalized["directory"], "");
        assert_eq!(normalized["payload"]["type"], "sync");
        assert_eq!(normalized["payload"]["properties"], json!({}));
        assert!(parse_global_event(
            "{\"directory\":\"/tmp\",\"payload\":{\"type\":\"sync\",\"properties\":{}}}"
        )
        .is_ok());
        for invalid in [
            "{not-json}",
            "[]",
            "{}",
            "{\"payload\":[]}",
            "{\"payload\":{\"type\":\"\"}}",
            "{\"payload\":{\"type\":\"sync\",\"properties\":[]}}",
            "{\"directory\":null,\"payload\":{\"type\":\"sync\"}}",
        ] {
            assert!(parse_global_event(invalid).is_err(), "{invalid}");
        }
        let oversized = json!({
            "directory": "x".repeat(4097),
            "payload": { "type": "sync", "properties": {} }
        });
        assert!(parse_global_event(&oversized.to_string()).is_err());
    }
}

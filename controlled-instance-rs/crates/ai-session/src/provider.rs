use crate::agent_subscription::AgentSubscriptionAdapter;
use crate::codex_app_server::CodexSubAgentTracker;
use crate::references::resolve_references;
use crate::resource_mentions::{
    build_resource_dispatch_context_with_browser, is_resource_reference,
};
use crate::{
    AiSession, AiSessionAttachmentDraftStreams, AiSessionConversationAttachmentStore,
    AiSessionMessageAttachmentInput, AiSessionRuntime, AiSessionStoreError,
    ProviderAttachmentSource, RetainedAiSessionMessageAttachment, StageMessageAttachmentsInput,
    StagedAiSessionMessageAttachments,
};
use async_trait::async_trait;
use chrono::{SecondsFormat, Utc};
use controlled_instance_protocol::{
    ai_session_side_chat_parent_provider_session_id, is_ai_session_root_lineage,
    is_ai_session_side_chat_lineage, mint_entity_id, AiSessionAttachmentKind,
    AiSessionAttachmentScopeType, AiSessionCommandInput, AiSessionCommandResult,
    AiSessionConversationAttachment, AiSessionGoal, AiSessionGoalStatus, AiSessionHistoryItem,
    AiSessionMentionCatalog, AiSessionMentionFileSearch, AiSessionMessageAttachmentMeta,
    AiSessionMessageTrigger, AiSessionMessageTriggerSourceType, AiSessionProviderCapability,
    AiSessionProviderTimelineCapabilities, AiSessionQueue, AiSessionTimeline,
    AiSessionTimelineItem, AiSessionTurnTimeline, AppSession, EmbeddedBrowserPage,
    BROWSER_AGENT_TOOL_NAMES,
};
pub use controlled_instance_protocol::{AiSessionBuiltinProvider, AI_SESSION_BUILTIN_PROVIDERS};
use futures_util::FutureExt;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    future::Future,
    path::PathBuf,
    pin::Pin,
    sync::{Arc, RwLock},
};
use tokio::sync::{broadcast, Mutex, OwnedMutexGuard};
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProviderError {
    pub code: String,
    pub message: String,
    pub status_code: u16,
}

impl ProviderError {
    pub fn new(code: impl Into<String>, message: impl Into<String>, status_code: u16) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            status_code,
        }
    }

    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::new("AI_SESSION_CONTROL_UNSUPPORTED", message, 400)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new("AI_SESSION_NOT_FOUND", message, 404)
    }

    pub fn conflict(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self::new(code, message, 409)
    }

    pub fn bad_gateway(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self::new(code, message, 502)
    }
}

impl std::fmt::Display for ProviderError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for ProviderError {}

fn materialization_failed(message: impl Into<String>) -> ProviderError {
    ProviderError::bad_gateway("AI_SESSION_MATERIALIZATION_FAILED", message)
}

fn with_browser_agent_tools(tools: Option<Vec<String>>) -> Option<Vec<String>> {
    let mut tools = tools.unwrap_or_default();
    for name in BROWSER_AGENT_TOOL_NAMES {
        if !tools.iter().any(|tool| tool == name) {
            tools.push((*name).to_string());
        }
    }
    Some(tools)
}

fn send_request_conflict() -> ProviderError {
    ProviderError::conflict(
        "AI_SESSION_SEND_REQUEST_CONFLICT",
        "The clientRequestId was already used for a different message.",
    )
}

impl From<crate::AiSessionAttachmentError> for ProviderError {
    fn from(error: crate::AiSessionAttachmentError) -> Self {
        Self::new(error.code, error.message, error.status_code)
    }
}

impl From<AiSessionStoreError> for ProviderError {
    fn from(error: AiSessionStoreError) -> Self {
        match error {
            AiSessionStoreError::NotFound => Self::not_found("AI session not found."),
            AiSessionStoreError::TitleConflict => Self::conflict(
                "AI_SESSION_RENAME_CONFLICT",
                "The session title changed before the rename was applied.",
            ),
            AiSessionStoreError::QueueRevisionConflict { current_revision } => Self::conflict(
                "AI_SESSION_QUEUE_REVISION_CONFLICT",
                format!("AI session queue changed at revision {current_revision}."),
            ),
            AiSessionStoreError::QueueItemNotFound => Self::new(
                "AI_SESSION_QUEUE_ITEM_NOT_FOUND",
                "Queued message not found.",
                404,
            ),
            AiSessionStoreError::QueueItemNotEditable => Self::conflict(
                "AI_SESSION_QUEUE_ITEM_NOT_EDITABLE",
                "Only queued messages can be edited.",
            ),
            AiSessionStoreError::QueueOrderInvalid => Self::conflict(
                "AI_SESSION_QUEUE_ORDER_INVALID",
                "Queue order must contain every currently queued message exactly once.",
            ),
            AiSessionStoreError::InvalidId => {
                Self::new("AI_SESSION_INVALID_ID", "AI Session id is invalid.", 400)
            }
            other => Self::new("AI_SESSION_PERSISTENCE_FAILED", other.to_string(), 500),
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum AiSessionPermissionMode {
    Ask,
    AutoReview,
    FullAccess,
}

impl AiSessionPermissionMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ask => "ask",
            Self::AutoReview => "auto-review",
            Self::FullAccess => "full-access",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AiSessionSendMode {
    Auto,
    Queue,
    Steer,
    Immediate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiSessionModelSelectionSource {
    Entity,
    Builtin,
}

impl AiSessionModelSelectionSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Entity => "entity",
            Self::Builtin => "builtin",
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionEntityModelSelection {
    pub model_entity_id: String,
    pub model_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_upstream_name: Option<String>,
}

impl AiSessionEntityModelSelection {
    pub fn upstream_name(&self) -> &str {
        self.model_upstream_name
            .as_deref()
            .unwrap_or(self.model_name.as_str())
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionBuiltinModelSelection {
    pub builtin_provider: AiSessionBuiltinProvider,
    pub model_name: String,
    pub model_upstream_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AiSessionModelSelection {
    Entity(AiSessionEntityModelSelection),
    Builtin(AiSessionBuiltinModelSelection),
}

impl From<AiSessionEntityModelSelection> for AiSessionModelSelection {
    fn from(selection: AiSessionEntityModelSelection) -> Self {
        Self::Entity(selection)
    }
}

impl From<AiSessionBuiltinModelSelection> for AiSessionModelSelection {
    fn from(selection: AiSessionBuiltinModelSelection) -> Self {
        Self::Builtin(selection)
    }
}

fn selection_text(object: &Map<String, Value>, key: &str, maximum: usize) -> Option<String> {
    let value = object.get(key)?.as_str()?.trim();
    if value.is_empty() || value.chars().count() > maximum {
        return None;
    }
    Some(value.to_string())
}

impl AiSessionModelSelection {
    pub fn entity(
        model_entity_id: impl Into<String>,
        model_name: impl Into<String>,
        model_upstream_name: Option<String>,
    ) -> Self {
        Self::Entity(AiSessionEntityModelSelection {
            model_entity_id: model_entity_id.into(),
            model_name: model_name.into(),
            model_upstream_name,
        })
    }

    pub fn builtin(model_name: impl Into<String>, model_upstream_name: impl Into<String>) -> Self {
        Self::Builtin(AiSessionBuiltinModelSelection {
            builtin_provider: AiSessionBuiltinProvider::OpenAi,
            model_name: model_name.into(),
            model_upstream_name: model_upstream_name.into(),
        })
    }

    pub fn is_entity(&self) -> bool {
        matches!(self, Self::Entity(_))
    }

    pub fn is_builtin(&self) -> bool {
        matches!(self, Self::Builtin(_))
    }

    pub fn entity_selection(&self) -> Option<&AiSessionEntityModelSelection> {
        match self {
            Self::Entity(selection) => Some(selection),
            Self::Builtin(_) => None,
        }
    }

    pub fn builtin_selection(&self) -> Option<&AiSessionBuiltinModelSelection> {
        match self {
            Self::Builtin(selection) => Some(selection),
            Self::Entity(_) => None,
        }
    }

    pub fn entity_id(&self) -> Option<&str> {
        self.entity_selection()
            .map(|selection| selection.model_entity_id.as_str())
    }

    pub fn display_name(&self) -> &str {
        match self {
            Self::Entity(selection) => selection.model_name.as_str(),
            Self::Builtin(selection) => selection.model_name.as_str(),
        }
    }

    pub fn upstream_name(&self) -> &str {
        match self {
            Self::Entity(selection) => selection.upstream_name(),
            Self::Builtin(selection) => selection.model_upstream_name.as_str(),
        }
    }

    pub fn source(&self) -> AiSessionModelSelectionSource {
        match self {
            Self::Entity(_) => AiSessionModelSelectionSource::Entity,
            Self::Builtin(_) => AiSessionModelSelectionSource::Builtin,
        }
    }

    pub fn provider_identity(&self) -> String {
        match self {
            Self::Entity(selection) => format!("entity:{}", selection.model_entity_id),
            Self::Builtin(selection) => format!("builtin:{}", selection.builtin_provider.as_str()),
        }
    }

    pub fn identity(&self) -> String {
        match self {
            Self::Entity(selection) => format!(
                "entity:{}:{}",
                selection.model_entity_id,
                selection.upstream_name()
            ),
            Self::Builtin(selection) => format!(
                "builtin:{}:{}",
                selection.builtin_provider.as_str(),
                selection.model_upstream_name
            ),
        }
    }

    pub fn same_provider(&self, other: &Self) -> bool {
        self.provider_identity() == other.provider_identity()
    }

    pub fn same_selection(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Entity(left), Self::Entity(right)) => {
                left.model_entity_id == right.model_entity_id
                    && match (
                        left.model_upstream_name.as_deref(),
                        right.model_upstream_name.as_deref(),
                    ) {
                        (Some(left), Some(right)) => left == right,
                        _ => {
                            left.upstream_name() == right.upstream_name()
                                || left.model_name == right.model_name
                        }
                    }
            }
            (Self::Builtin(left), Self::Builtin(right)) => {
                left.builtin_provider == right.builtin_provider
                    && left.model_upstream_name == right.model_upstream_name
            }
            _ => false,
        }
    }

    pub fn is_allowed_for_agent(&self, agent: &str) -> bool {
        match self {
            Self::Entity(_) => true,
            Self::Builtin(selection) => {
                agent == "codex" && selection.builtin_provider == AiSessionBuiltinProvider::OpenAi
            }
        }
    }

    fn from_value(value: &Value) -> Option<Self> {
        let object = value.as_object()?;
        let has_entity = object.contains_key("modelEntityId");
        let has_builtin = object.contains_key("builtinProvider");
        match (has_entity, has_builtin) {
            (true, true) | (false, false) => return None,
            (true, false) => {
                let model_entity_id = selection_text(object, "modelEntityId", 120)?;
                let model_name = selection_text(object, "modelName", 240)?;
                let model_upstream_name = match object.get("modelUpstreamName") {
                    None => None,
                    Some(Value::String(value)) => {
                        let value = value.trim();
                        if value.is_empty() || value.chars().count() > 240 {
                            return None;
                        }
                        Some(value.to_string())
                    }
                    Some(_) => return None,
                };
                Some(Self::Entity(AiSessionEntityModelSelection {
                    model_entity_id,
                    model_name,
                    model_upstream_name,
                }))
            }
            (false, true) => {
                let provider =
                    AiSessionBuiltinProvider::parse(object.get("builtinProvider")?.as_str()?)?;
                let model_name = selection_text(object, "modelName", 240)?;
                let model_upstream_name = selection_text(object, "modelUpstreamName", 240)?;
                Some(Self::Builtin(AiSessionBuiltinModelSelection {
                    builtin_provider: provider,
                    model_name,
                    model_upstream_name,
                }))
            }
        }
    }
}

impl Serialize for AiSessionModelSelection {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        match self {
            Self::Entity(selection) => selection.serialize(serializer),
            Self::Builtin(selection) => selection.serialize(serializer),
        }
    }
}

impl<'de> Deserialize<'de> for AiSessionModelSelection {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let value = Value::deserialize(deserializer)?;
        Self::from_value(&value)
            .ok_or_else(|| serde::de::Error::custom("AI session model selection is invalid."))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiSessionModelSelectionIntent {
    /// A selection already stored on a session. A removed model is reported as
    /// a stale session selection so callers can ask the user to choose again.
    Session,
    /// A fresh selection supplied by a control action. A missing target is
    /// distinct from a stale session selection.
    Target,
}

/// Resolves a wire model selection against the instance's authoritative private
/// catalog. Provider implementations only consume the normalized stable
/// identity; catalog ownership and error semantics stay outside the adapter.
pub trait AiSessionModelSelectionResolver: Send + Sync {
    fn resolve(
        &self,
        agent: &str,
        requested: Option<&AiSessionModelSelection>,
        intent: AiSessionModelSelectionIntent,
    ) -> Result<Option<AiSessionModelSelection>, ProviderError>;

    /// Project the model/provider reported by a provider's authoritative
    /// session snapshot into the instance's public catalog identity.
    ///
    /// A configured projector intentionally returns `None` when the observed
    /// model is not in the instance catalog. Callers must distinguish that
    /// case from "no projector configured" through
    /// [`Self::supports_observed_model_projection`].
    fn project_observed_model_selection(
        &self,
        _agent: &str,
        _model_provider: &str,
        _model: &str,
    ) -> Option<AiSessionModelSelection> {
        None
    }

    fn supports_observed_model_projection(&self, _agent: &str) -> bool {
        false
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionReference {
    pub kind: String,
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionRuntimePathInput {
    #[serde(rename = "type")]
    pub runtime_path_type: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionAttachmentInput {
    pub id: String,
    #[serde(default)]
    pub kind: Option<AiSessionAttachmentKind>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub mime: Option<String>,
    #[serde(default)]
    pub size: Option<u64>,
    pub source: AiSessionAttachmentSourceInput,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum AiSessionAttachmentSourceInput {
    Inline { encoding: String, data: String },
    RuntimePath { path: String },
    UploadRef,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionMessageInput {
    pub message: String,
    #[serde(default)]
    pub mode: Option<AiSessionSendMode>,
    #[serde(default)]
    pub client_request_id: Option<String>,
    #[serde(default)]
    pub attachments: Vec<AiSessionAttachmentInput>,
    #[serde(default)]
    pub references: Vec<AiSessionReference>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mentions: Vec<crate::AiSessionMentionSpan>,
    #[serde(default)]
    pub permission_mode: Option<AiSessionPermissionMode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionCreateInput {
    pub agent: String,
    pub cwd: AiSessionRuntimePathInput,
    #[serde(default)]
    pub cwd_folder_id: Option<String>,
    #[serde(default)]
    pub git_selection: Option<Value>,
    #[serde(default)]
    pub workspace_selection: Option<Value>,
    #[serde(default)]
    pub model_selection: Option<AiSessionModelSelection>,
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    #[serde(default)]
    pub story_id: Option<String>,
    #[serde(flatten)]
    pub message: AiSessionMessageInput,
}

#[derive(Debug, Clone)]
pub struct ProviderCreateInput {
    pub cwd: PathBuf,
    pub runtime_workspace_roots: Vec<PathBuf>,
    pub permission_mode: Option<AiSessionPermissionMode>,
    pub model_selection: Option<AiSessionModelSelection>,
    pub reasoning_effort: Option<String>,
    pub story_agent_tools: Option<Vec<String>>,
    pub appended_prompt: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ProviderCreateResult {
    pub provider_session_id: String,
    pub cwd: PathBuf,
    pub model_selection: Option<AiSessionModelSelection>,
    pub reasoning_effort: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ProviderForkInput {
    pub through_turn_id: Option<String>,
    pub cwd: Option<PathBuf>,
    pub story_agent_tools: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default)]
pub struct ProviderSideChatForkInput {
    pub story_agent_tools: Option<Vec<String>>,
}

#[derive(Debug, Clone)]
pub struct ProviderResumeResult {
    pub model_selection: Option<AiSessionModelSelection>,
    pub reasoning_effort: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ProviderAttachment {
    pub meta: AiSessionMessageAttachmentMeta,
    pub path: PathBuf,
    pub source: ProviderAttachmentSource,
    pub runtime_path: Option<PathBuf>,
}

#[derive(Debug, Clone)]
pub struct ProviderMessage {
    pub message: String,
    pub attachments: Vec<ProviderAttachment>,
    pub references: Vec<AiSessionReference>,
    pub permission_mode: Option<AiSessionPermissionMode>,
    pub message_id: Option<String>,
    pub user_message_attachments: Vec<AiSessionConversationAttachment>,
    pub story_agent_tools: Option<Vec<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiSessionMessageDeliveryState {
    Queued,
    Written,
}

#[derive(Debug, Clone)]
pub struct ProviderAction {
    pub action: String,
    pub turn_id: Option<String>,
    pub provider_turn_id: Option<String>,
    pub decision: Option<String>,
    pub queue_id: Option<String>,
    /// Control-only response text (for example an already-ended turn). It is
    /// owned by the provider result until the controller commits completion;
    /// it is neither a wire field nor persisted provider metadata.
    pub completion_text: Option<String>,
}

impl ProviderAction {
    pub fn simple(action: &str) -> Self {
        Self {
            action: action.to_string(),
            turn_id: None,
            provider_turn_id: None,
            decision: None,
            queue_id: None,
            completion_text: None,
        }
    }
}

#[derive(Clone, Copy)]
enum AttachmentFailurePolicy {
    Rollback,
    Preserve,
}

#[derive(Debug, Clone)]
pub struct AiSessionActionResult {
    pub session: AiSession,
    pub provider: String,
    pub action: ProviderAction,
}

/// Serialized dispatch handle for session trigger delivery. The underlying
/// per-session mutex stays held for the entire closure so the caller can make
/// trigger-side reservations and provider dispatch decisions atomically
/// against the latest authoritative AI Session state.
pub struct TriggerDispatchGate {
    controller: Arc<AiSessionController>,
    _guard: OwnedMutexGuard<()>,
    session: AiSession,
    busy: bool,
    has_pending_user_queue: bool,
    steer_supported: bool,
    dispatched: bool,
}

impl TriggerDispatchGate {
    pub fn session(&self) -> &AiSession {
        &self.session
    }

    pub fn busy(&self) -> bool {
        self.busy
    }

    pub fn has_pending_user_queue(&self) -> bool {
        self.has_pending_user_queue
    }

    pub fn steer_supported(&self) -> bool {
        self.steer_supported
    }

    pub async fn start(
        &mut self,
        input: ProviderMessageInput,
    ) -> Result<AiSessionActionResult, ProviderError> {
        if self.dispatched {
            return Err(ProviderError::conflict(
                "AI_SESSION_DISPATCH_ALREADY_USED",
                "The AI Session dispatch gate already started or steered a turn.",
            ));
        }
        if self.busy {
            return Err(ProviderError::conflict(
                "AI_SESSION_BUSY",
                "AI session is busy. Queue the message or steer it into the running turn.",
            ));
        }
        self.dispatched = true;
        let session = self.session.clone();
        let input = self.controller.normalize_dispatch_input(&session, input)?;
        let staged =
            self.controller
                .stage_message(&session, &input.message, input.message_id.as_deref())?;
        let previous_revision = self.controller.runtime.revision();
        let result = self
            .controller
            .start(
                &session,
                &input,
                &staged,
                AttachmentFailurePolicy::Rollback,
                true,
            )
            .await;
        self.controller.notify_if_runtime_changed(previous_revision);
        result
    }

    pub async fn steer(
        &mut self,
        input: ProviderMessageInput,
    ) -> Result<AiSessionActionResult, ProviderError> {
        if self.dispatched {
            return Err(ProviderError::conflict(
                "AI_SESSION_DISPATCH_ALREADY_USED",
                "The AI Session dispatch gate already started or steered a turn.",
            ));
        }
        if !self.busy {
            return Err(ProviderError::conflict(
                "AI_SESSION_NOT_ACTIVE",
                "AI session is not active.",
            ));
        }
        if !self.steer_supported {
            return Err(steer_unsupported(&self.session.agent));
        }
        self.dispatched = true;
        let session = self.session.clone();
        let input = self.controller.normalize_dispatch_input(&session, input)?;
        let staged =
            self.controller
                .stage_message(&session, &input.message, input.message_id.as_deref())?;
        self.controller
            .steer(
                &session,
                &input,
                &staged,
                AttachmentFailurePolicy::Rollback,
                true,
            )
            .await
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionCreateResult {
    pub disposition: String,
    pub ai_session_id: String,
    pub provider_session_id: String,
    pub creation_source: String,
}

#[derive(Debug, Clone, Default)]
pub struct AiSessionManagedCreateOptions {
    pub runtime_workspace_roots: Vec<PathBuf>,
    pub agent_tools: Option<Vec<String>>,
    pub appended_prompt: Option<String>,
    pub materialization_timeout: Option<std::time::Duration>,
    /// Internal Control Plane provenance for the first accepted message.
    pub sender_control_plane_id: Option<String>,
}

#[async_trait::async_trait]
pub trait AiSessionStoryAgentToolResolver: Send + Sync {
    async fn resolve(&self, agent: &str, story_id: Option<&str>) -> Vec<String>;
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionResumeResult {
    pub disposition: String,
    pub ai_session_id: String,
    pub provider_session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_session_id: Option<String>,
    pub creation_source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionForkResult {
    pub disposition: String,
    pub ai_session_id: String,
    pub provider_session_id: String,
    pub creation_source: String,
}

#[derive(Debug, Clone)]
pub struct ProviderForkCreation {
    pub source: AiSession,
    pub through_turn_id: Option<String>,
    pub created: ProviderCreateResult,
}

#[derive(Debug, Clone)]
pub enum ProviderEvent {
    ThreadDiscovered {
        provider_session_id: String,
        cwd: String,
        name: Option<String>,
        model_selection: Option<AiSessionModelSelection>,
        reasoning_effort: Option<String>,
        status: String,
        phase: Option<String>,
        active_turn_id: Option<String>,
        parent_provider_session_id: Option<String>,
    },
    ThreadSnapshot {
        provider_session_id: String,
        cwd: Option<String>,
        name: Option<String>,
        model: Option<String>,
        model_provider: Option<String>,
        model_selection: Option<AiSessionModelSelection>,
        reasoning_effort: Option<String>,
        status: String,
        phase: Option<String>,
    },
    // Test-owned observation barrier on the production consumer queue. It
    // acknowledges preceding events; no timing or golden-dependent settling.
    #[cfg(test)]
    OwnerBarrier {
        committed: Arc<tokio::sync::Notify>,
    },
    // Internal provider boundary: one atomic authority snapshot, never a wire response.
    AdapterSnapshot {
        provider_session_id: String,
        snapshot: Box<crate::provider_snapshot::ProviderSessionSnapshot>,
    },
    TurnStarted {
        provider_session_id: String,
        turn_id: String,
        started_at: Option<String>,
    },
    TurnCompleted {
        provider_session_id: String,
        turn_id: Option<String>,
        status: Option<String>,
        error: Option<String>,
        completed_at: Option<String>,
    },
    SessionError {
        provider_session_id: String,
        error: String,
    },
    ContextCompaction {
        provider_session_id: String,
        turn_id: String,
        item_id: String,
        status: String,
        observed_at: Option<String>,
    },
    ThreadClosed {
        provider_session_id: String,
    },
    ProviderSessionLifecycle {
        provider_session_id: String,
        disposition: String,
    },
    UserMessage {
        provider_session_id: String,
        turn_id: String,
        item_id: String,
        text: String,
        observed_at: Option<String>,
        completed: bool,
    },
    AgentMessageDelta {
        provider_session_id: String,
        turn_id: String,
        item_id: String,
        delta: String,
    },
    AgentMessageCompleted {
        provider_session_id: String,
        turn_id: String,
        item_id: String,
        text: String,
        observed_at: Option<String>,
    },
    GoalUpdated {
        provider_session_id: String,
        goal: Option<AiSessionGoal>,
    },
    TimelineItem {
        provider_session_id: String,
        item: controlled_instance_protocol::AiSessionTimelineItem,
    },
    TimelineItemDelta {
        provider_session_id: String,
        turn_id: String,
        item_id: String,
        field: String,
        delta: String,
    },
    SubAgentSnapshot {
        provider_session_id: String,
        sub_agents: Vec<Value>,
    },
    SubAgentActivity {
        provider_session_id: String,
        updates: Vec<Value>,
    },
    ToolActivity {
        provider_session_id: String,
        turn_id: Option<String>,
        item: Value,
        running: bool,
        observed_at: Option<String>,
    },
    ApprovalRequested {
        provider_session_id: String,
        turn_id: Option<String>,
        summary: String,
        kind: String,
        item_id: Option<String>,
    },
    ApprovalResolved {
        provider_session_id: String,
        decision: String,
    },
    ConnectionChanged {
        connected: bool,
    },
}

/// Internal control observations commit to the same owner as realtime events.
/// Providers choose whether an accepted reply itself resolves approval or only
/// authoritative before/after snapshots can do so. No public/persisted fields.
pub enum ProviderApprovalUpdate {
    Resolved,
    Snapshot(Box<crate::provider_snapshot::ProviderSessionSnapshot>),
}
pub type ProviderApprovalObserver<'a> = dyn Fn(ProviderApprovalUpdate) -> futures_util::future::BoxFuture<'a, Result<(), ProviderError>>
    + Send
    + Sync
    + 'a;

#[async_trait]
pub trait AiSessionControlProvider: Send + Sync {
    fn agent(&self) -> &str;

    fn capability(&self) -> AiSessionProviderCapability;

    fn subscription_adapter(&self) -> Option<Arc<dyn AgentSubscriptionAdapter>> {
        None
    }

    /// The adapter owns the provenance of its accepted message. OpenCode
    /// acknowledgements share its realtime stream; Codex uses control priority.
    fn acknowledgement_source(&self) -> &'static str {
        "control"
    }

    fn session_actions(&self, status: Option<&str>) -> Value {
        default_provider_actions(status)
    }

    /// Action projection may depend on the existing App owner, not just the
    /// agent. Providers must derive it from the authoritative session binding.
    fn session_actions_for(&self, _session: &AiSession, status: Option<&str>) -> Value {
        self.session_actions(status)
    }

    fn timeline_capabilities(&self) -> AiSessionProviderTimelineCapabilities {
        self.capability().timeline
    }

    /// Provider sessions that cannot be restored after archiving must be
    /// detached instead of archived when the user closes an AI Session.
    fn close_detaches_provider_session(&self) -> bool {
        false
    }

    fn interrupt_preserves_turn(&self) -> bool {
        false
    }

    fn subscribe_events(&self) -> Option<broadcast::Receiver<ProviderEvent>> {
        None
    }

    async fn create_session(
        &self,
        _input: ProviderCreateInput,
    ) -> Result<ProviderCreateResult, ProviderError> {
        Err(ProviderError::unsupported(format!(
            "{} does not support direct AI session creation.",
            self.agent()
        )))
    }

    async fn read_session(
        &self,
        _provider_session_id: &str,
    ) -> Result<Option<crate::ProviderSessionSnapshot>, ProviderError> {
        Ok(None)
    }

    async fn start_message(
        &self,
        _session: &AiSession,
        _input: ProviderMessage,
    ) -> Result<ProviderAction, ProviderError> {
        Err(ProviderError::unsupported(format!(
            "{} sessions do not support starting turns.",
            self.agent()
        )))
    }

    fn message_acknowledged(
        &self,
        _session: &AiSession,
        _action: &ProviderAction,
        _accepted: bool,
    ) {
    }

    async fn steer_message(
        &self,
        _session: &AiSession,
        _input: ProviderMessage,
    ) -> Result<ProviderAction, ProviderError> {
        Err(steer_unsupported(self.agent()))
    }

    async fn interrupt(&self, _session: &AiSession) -> Result<ProviderAction, ProviderError> {
        Err(ProviderError::unsupported(format!(
            "{} sessions do not support turn interruption.",
            self.agent()
        )))
    }

    /// Commit each authoritative control observation before returning. A
    /// successful reply is not necessarily an approval-state transition.
    async fn resolve_approval(
        &self,
        _session: &AiSession,
        _decision: &str,
        _observe: &ProviderApprovalObserver<'_>,
    ) -> Result<ProviderAction, ProviderError> {
        Err(ProviderError::unsupported(format!(
            "{} sessions do not expose structured approval control.",
            self.agent()
        )))
    }

    async fn resolve_approval_with_request(
        &self,
        session: &AiSession,
        decision: &str,
        _approval_request_id: Option<&str>,
        observe: &ProviderApprovalObserver<'_>,
    ) -> Result<ProviderAction, ProviderError> {
        self.resolve_approval(session, decision, observe).await
    }

    async fn rename_session(
        &self,
        _session: &AiSession,
        _title: &str,
    ) -> Result<(), ProviderError> {
        Err(ProviderError::unsupported(format!(
            "{} sessions do not support renaming.",
            self.agent()
        )))
    }

    async fn resume_session(
        &self,
        _session: &AiSession,
    ) -> Result<ProviderResumeResult, ProviderError> {
        Err(ProviderError::unsupported(format!(
            "{} sessions do not support resuming.",
            self.agent()
        )))
    }

    async fn resume_session_with_story_tools(
        &self,
        session: &AiSession,
        _story_agent_tools: Option<Vec<String>>,
    ) -> Result<ProviderResumeResult, ProviderError> {
        self.resume_session(session).await
    }

    async fn fork_session(
        &self,
        _source: &AiSession,
        _input: ProviderForkInput,
    ) -> Result<ProviderCreateResult, ProviderError> {
        Err(ProviderError::unsupported(format!(
            "{} sessions do not support Fork.",
            self.agent()
        )))
    }

    async fn fork_side_chat(
        &self,
        _source: &AiSession,
        _input: ProviderSideChatForkInput,
    ) -> Result<ProviderCreateResult, ProviderError> {
        Err(ProviderError::new(
            "AI_SESSION_SIDE_CHAT_UNSUPPORTED",
            format!("{} does not support ephemeral side chats.", self.agent()),
            409,
        ))
    }

    async fn update_model_selection(
        &self,
        _session: &AiSession,
        _selection: &AiSessionModelSelection,
    ) -> Result<Option<AiSessionModelSelection>, ProviderError> {
        Err(ProviderError::unsupported(format!(
            "{} sessions do not support in-session model switching.",
            self.agent()
        )))
    }

    async fn update_reasoning_effort(
        &self,
        _session: &AiSession,
        _reasoning_effort: &str,
    ) -> Result<Option<String>, ProviderError> {
        Err(ProviderError::unsupported(format!(
            "{} sessions do not support in-session reasoning effort changes.",
            self.agent()
        )))
    }

    async fn archive_session(&self, _provider_session_id: &str) -> Result<(), ProviderError> {
        Err(ProviderError::unsupported(format!(
            "{} sessions do not support archiving.",
            self.agent()
        )))
    }

    async fn delete_session(&self, _provider_session_id: &str) -> Result<(), ProviderError> {
        Err(ProviderError::unsupported(format!(
            "{} sessions do not support deletion.",
            self.agent()
        )))
    }

    async fn active_session_exists(
        &self,
        _provider_session_id: &str,
    ) -> Result<Option<bool>, ProviderError> {
        Ok(None)
    }

    async fn unsubscribe_session(&self, _provider_session_id: &str) -> Result<(), ProviderError> {
        Ok(())
    }

    async fn mention_catalog(
        &self,
        session: &AiSession,
    ) -> Result<AiSessionMentionCatalog, ProviderError> {
        crate::workspace_mentions::workspace_mention_source().catalog(session)
    }

    async fn search_mention_files(
        &self,
        session: &AiSession,
        query: &str,
    ) -> Result<AiSessionMentionFileSearch, ProviderError> {
        crate::workspace_mentions::workspace_mention_source().search_files(session, query)
    }

    async fn execute_command(
        &self,
        _session: &AiSession,
        _input: &AiSessionCommandInput,
    ) -> Result<AiSessionCommandResult, ProviderError> {
        Err(ProviderError::unsupported(format!(
            "{} sessions do not support commands.",
            self.agent()
        )))
    }

    async fn timeline(&self, _session: &AiSession) -> Result<AiSessionTimeline, ProviderError> {
        Err(ProviderError::unsupported(format!(
            "{} sessions do not expose Timeline reads.",
            self.agent()
        )))
    }

    async fn turn_timeline(
        &self,
        _session: &AiSession,
        _turn_id: &str,
    ) -> Result<AiSessionTurnTimeline, ProviderError> {
        Err(ProviderError::unsupported(format!(
            "{} sessions do not expose per-turn Timeline reads.",
            self.agent()
        )))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompletedCreateOperation {
    client_request_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    fingerprint: Option<String>,
    result: AiSessionCreateResult,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateOperationStore {
    #[serde(default = "default_operation_version")]
    version: u8,
    #[serde(default)]
    completed: Vec<CompletedCreateOperation>,
}

fn default_operation_version() -> u8 {
    2
}

type SharedOperation<T> =
    futures_util::future::Shared<Pin<Box<dyn Future<Output = Result<T, ProviderError>> + Send>>>;

pub struct AiSessionController {
    runtime: Arc<AiSessionRuntime>,
    attachments: Arc<AiSessionConversationAttachmentStore>,
    attachment_streams: Arc<AiSessionAttachmentDraftStreams>,
    providers: RwLock<BTreeMap<String, Arc<dyn AiSessionControlProvider>>>,
    model_selection_resolver: RwLock<Option<Arc<dyn AiSessionModelSelectionResolver>>>,
    story_agent_tool_resolver: RwLock<Option<Arc<dyn AiSessionStoryAgentToolResolver>>>,
    changes: broadcast::Sender<()>,
    create_lock: Mutex<()>,
    completed_creates: Mutex<HashMap<String, CompletedCreateOperation>>,
    pending_creates: Mutex<HashMap<String, (String, SharedOperation<AiSessionCreateResult>)>>,
    create_store_path: Option<PathBuf>,
    session_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    completed_sends: Mutex<HashMap<String, (String, AiSessionActionResult)>>,
    pending_sends: Mutex<HashMap<String, (String, SharedOperation<AiSessionActionResult>)>>,
    pending_settings: Mutex<HashSet<String>>,
    draining_queues: Mutex<HashSet<String>>,
    tool_activity: Mutex<HashMap<(String, String), ToolActivityTracker>>,
    sub_agents: Mutex<HashMap<(String, String), CodexSubAgentTracker>>,
    sub_agent_lifecycles: Mutex<HashMap<(String, String), Value>>,
    resource_dispatch: RwLock<Option<ResourceDispatchSource>>,
}

#[derive(Clone)]
struct ResourceDispatchSource {
    instance_id: String,
    app_sessions: Arc<dyn Fn() -> Vec<AppSession> + Send + Sync>,
    ai_sessions: Arc<dyn Fn() -> Vec<AiSession> + Send + Sync>,
    browser_pages: Arc<dyn Fn() -> Vec<EmbeddedBrowserPage> + Send + Sync>,
}

struct PreparedProviderDispatch {
    references: Vec<AiSessionReference>,
    context: Option<String>,
}

#[derive(Default)]
struct ToolActivityTracker {
    seen_tool_ids: HashSet<String>,
    active_tools: Vec<(String, Value)>,
    context_compaction: Option<Value>,
}

#[derive(Debug, Clone)]
struct ToolActivityState {
    current_tool: Option<Value>,
    tool_calls_since_last_message: u64,
}

impl ToolActivityTracker {
    fn started(&mut self, tool: Value) -> ToolActivityState {
        self.context_compaction = None;
        let Some(id) = tool
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(ToString::to_string)
        else {
            return self.snapshot();
        };
        if self.seen_tool_ids.contains(&id) {
            return self.snapshot();
        }
        self.seen_tool_ids.insert(id.clone());
        self.active_tools.retain(|(known, _)| known != &id);
        self.active_tools.push((id, tool.clone()));
        self.snapshot()
    }

    fn completed(&mut self, tool: Value) -> ToolActivityState {
        let Some(id) = tool
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(ToString::to_string)
        else {
            return self.snapshot();
        };
        self.seen_tool_ids.insert(id.clone());
        self.active_tools.retain(|(known, _)| known != &id);
        self.snapshot()
    }

    fn compacting(
        &mut self,
        turn_id: &str,
        status: &str,
        observed_at: Option<&str>,
    ) -> ToolActivityState {
        let mut tool = Map::new();
        tool.insert(
            "id".to_string(),
            json!(format!("context_compaction:{turn_id}")),
        );
        tool.insert("kind".to_string(), json!("context-compaction"));
        tool.insert(
            "name".to_string(),
            json!(if status == "completed" {
                "Context compacted"
            } else {
                "Compacting context…"
            }),
        );
        if status == "running" {
            if let Some(observed_at) = observed_at {
                tool.insert("startedAt".to_string(), json!(observed_at));
            }
        }
        self.context_compaction = Some(Value::Object(tool));
        self.snapshot()
    }

    fn reset_for_agent_message(&mut self) -> ToolActivityState {
        self.seen_tool_ids.clear();
        self.active_tools.clear();
        self.context_compaction = None;
        self.snapshot()
    }

    fn clear_active_tools(&mut self) -> ToolActivityState {
        self.active_tools.clear();
        self.context_compaction = None;
        self.snapshot()
    }

    fn snapshot(&self) -> ToolActivityState {
        ToolActivityState {
            current_tool: self
                .context_compaction
                .clone()
                .or_else(|| self.active_tools.last().map(|(_, tool)| tool.clone())),
            tool_calls_since_last_message: self.seen_tool_ids.len() as u64,
        }
    }
}

impl AiSessionController {
    pub fn new(
        runtime: Arc<AiSessionRuntime>,
        attachments: Arc<AiSessionConversationAttachmentStore>,
        attachment_streams: Arc<AiSessionAttachmentDraftStreams>,
        create_store_path: Option<PathBuf>,
    ) -> Arc<Self> {
        let (changes, _) = broadcast::channel(64);
        let controller = Arc::new(Self {
            runtime,
            attachments,
            attachment_streams,
            providers: RwLock::new(BTreeMap::new()),
            model_selection_resolver: RwLock::new(None),
            story_agent_tool_resolver: RwLock::new(None),
            changes,
            create_lock: Mutex::new(()),
            completed_creates: Mutex::new(HashMap::new()),
            pending_creates: Mutex::new(HashMap::new()),
            create_store_path,
            session_locks: Mutex::new(HashMap::new()),
            completed_sends: Mutex::new(HashMap::new()),
            pending_sends: Mutex::new(HashMap::new()),
            pending_settings: Mutex::new(HashSet::new()),
            draining_queues: Mutex::new(HashSet::new()),
            tool_activity: Mutex::new(HashMap::new()),
            sub_agents: Mutex::new(HashMap::new()),
            sub_agent_lifecycles: Mutex::new(HashMap::new()),
            resource_dispatch: RwLock::new(None),
        });
        controller.restore_queued_attachment_owners();
        controller.restore_completed_creates();
        controller
    }

    pub fn set_terminal_resource_dispatch_source(
        &self,
        instance_id: String,
        app_sessions: Arc<dyn Fn() -> Vec<AppSession> + Send + Sync>,
    ) {
        self.set_resource_dispatch_source(
            instance_id,
            app_sessions,
            Arc::new(Vec::new),
            Arc::new(Vec::new),
        );
    }

    pub fn set_resource_dispatch_source(
        &self,
        instance_id: String,
        app_sessions: Arc<dyn Fn() -> Vec<AppSession> + Send + Sync>,
        ai_sessions: Arc<dyn Fn() -> Vec<AiSession> + Send + Sync>,
        browser_pages: Arc<dyn Fn() -> Vec<EmbeddedBrowserPage> + Send + Sync>,
    ) {
        *self
            .resource_dispatch
            .write()
            .expect("resource dispatch lock") = Some(ResourceDispatchSource {
            instance_id,
            app_sessions,
            ai_sessions,
            browser_pages,
        });
    }

    fn prepare_provider_dispatch(
        &self,
        current_session_id: &str,
        references: &[AiSessionReference],
    ) -> Result<PreparedProviderDispatch, ProviderError> {
        if !references.iter().any(is_resource_reference) {
            return Ok(PreparedProviderDispatch {
                references: references.to_vec(),
                context: None,
            });
        }
        let source = self
            .resource_dispatch
            .read()
            .expect("resource dispatch lock")
            .clone()
            .ok_or_else(|| {
                ProviderError::new(
                    "AI_SESSION_REFERENCE_UNAVAILABLE",
                    "Resource references require a controlled-instance identity.",
                    409,
                )
            })?;
        let needs = |kind: &str| references.iter().any(|reference| reference.kind == kind);
        let context = build_resource_dispatch_context_with_browser(
            &source.instance_id,
            current_session_id,
            &needs("terminal")
                .then(|| (source.app_sessions)())
                .unwrap_or_default(),
            &needs("ai-session")
                .then(|| (source.ai_sessions)())
                .unwrap_or_default(),
            &needs("browser-tab")
                .then(|| (source.browser_pages)())
                .unwrap_or_default(),
            references,
        )?;
        Ok(PreparedProviderDispatch {
            references: references
                .iter()
                .filter(|reference| !is_resource_reference(reference))
                .cloned()
                .collect(),
            context,
        })
    }

    fn restore_queued_attachment_owners(&self) {
        for session in self.runtime.list() {
            for item in &session.queue.items {
                let attachment_ids = item
                    .get("attachments")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|attachment| attachment.get("id").and_then(Value::as_str))
                    .map(ToString::to_string)
                    .collect::<Vec<_>>();
                if attachment_ids.is_empty() {
                    continue;
                }
                let message_id = item
                    .get("messageId")
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
                    .or_else(|| {
                        self.attachments
                            .message_id_for_attachments(&session.id, &attachment_ids)
                    });
                if let Some(message_id) = message_id {
                    if let Err(error) = self.attachments.claim_message_attachments(
                        &session.id,
                        &message_id,
                        &attachment_ids,
                    ) {
                        tracing::warn!(
                            session_id = %session.id,
                            %message_id,
                            %error,
                            "could not restore queued attachment ownership"
                        );
                    }
                }
            }
        }
    }

    pub fn runtime(&self) -> &Arc<AiSessionRuntime> {
        &self.runtime
    }

    pub fn attachments(&self) -> &Arc<AiSessionConversationAttachmentStore> {
        &self.attachments
    }

    pub fn set_model_selection_resolver(&self, resolver: Arc<dyn AiSessionModelSelectionResolver>) {
        *self
            .model_selection_resolver
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(resolver);
    }

    pub fn set_story_agent_tool_resolver(
        &self,
        resolver: Arc<dyn AiSessionStoryAgentToolResolver>,
    ) {
        *self
            .story_agent_tool_resolver
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(resolver);
    }

    async fn resolve_story_agent_tools(
        &self,
        agent: &str,
        story_id: Option<&str>,
    ) -> Option<Vec<String>> {
        let resolver = self
            .story_agent_tool_resolver
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()?;
        Some(resolver.resolve(agent, story_id).await)
    }

    fn resolve_model_selection(
        &self,
        agent: &str,
        requested: Option<&AiSessionModelSelection>,
        intent: AiSessionModelSelectionIntent,
    ) -> Result<Option<AiSessionModelSelection>, ProviderError> {
        let resolver = self
            .model_selection_resolver
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        match resolver {
            Some(resolver) => resolver.resolve(agent, requested, intent),
            None => Ok(requested.cloned()),
        }
    }

    pub fn project_observed_model_selection(
        &self,
        agent: &str,
        model_provider: &str,
        model: &str,
    ) -> Option<Option<AiSessionModelSelection>> {
        let resolver = self
            .model_selection_resolver
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()?;
        resolver
            .supports_observed_model_projection(agent)
            .then(|| resolver.project_observed_model_selection(agent, model_provider, model))
    }

    pub fn attachment_streams(&self) -> &Arc<AiSessionAttachmentDraftStreams> {
        &self.attachment_streams
    }

    pub fn subscribe_changes(&self) -> broadcast::Receiver<()> {
        self.changes.subscribe()
    }

    fn notify_change(&self) {
        let _ = self.changes.send(());
    }

    fn notify_if_runtime_changed(&self, previous_revision: u64) {
        if self.runtime.revision() != previous_revision {
            self.notify_change();
        }
    }

    pub fn register_provider(self: &Arc<Self>, provider: Arc<dyn AiSessionControlProvider>) {
        let agent = provider.agent().to_string();
        self.providers
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(agent.clone(), provider.clone());
        if let Some(mut events) = provider.subscribe_events() {
            let Ok(runtime) = tokio::runtime::Handle::try_current() else {
                tracing::warn!(
                    agent,
                    "AI session provider event loop requires a Tokio runtime"
                );
                return;
            };
            let controller = Arc::downgrade(self);
            let drain_runtime = runtime.clone();
            let event_agent = agent.clone();
            runtime.spawn(async move {
                while let Ok(event) = events.recv().await {
                    let Some(controller) = controller.upgrade() else {
                        break;
                    };
                    let completed_provider_session_id = match &event {
                        ProviderEvent::TurnCompleted {
                            provider_session_id,
                            ..
                        } => Some(provider_session_id.clone()),
                        ProviderEvent::AdapterSnapshot {
                            provider_session_id,
                            snapshot,
                        } if snapshot.status == "idle" => Some(provider_session_id.clone()),
                        _ => None,
                    };
                    if controller
                        .apply_scoped_provider_event(&event_agent, event)
                        .await
                    {
                        controller.notify_change();
                    }
                    if let Some(provider_session_id) = completed_provider_session_id {
                        if let Some(session) =
                            controller.runtime.list().into_iter().find(|session| {
                                session.agent == event_agent
                                    && session.provider_session_id.as_deref()
                                        == Some(provider_session_id.as_str())
                            })
                        {
                            if session.status != "idle" {
                                continue;
                            }
                            let controller = controller.clone();
                            drain_runtime.spawn(async move {
                                controller.drain_queue(&session.id).await;
                            });
                        }
                    }
                }
            });
        }
    }

    pub fn provider(
        &self,
        agent: &str,
    ) -> Result<Arc<dyn AiSessionControlProvider>, ProviderError> {
        self.providers
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(agent)
            .cloned()
            .ok_or_else(|| {
                ProviderError::unsupported(format!(
                    "{agent} sessions do not support direct control yet."
                ))
            })
    }

    pub fn provider_capabilities(&self) -> Vec<AiSessionProviderCapability> {
        let mut capabilities = self
            .providers
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .values()
            .map(|provider| provider.capability())
            .collect::<Vec<_>>();
        capabilities.sort_by_key(|provider| provider_order(&provider.agent));
        capabilities
    }

    pub fn subscription_adapter(&self, agent: &str) -> Option<Arc<dyn AgentSubscriptionAdapter>> {
        self.providers
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(agent)
            .and_then(|provider| provider.subscription_adapter())
    }

    pub fn require_subscription_adapter(
        &self,
        agent: &str,
    ) -> Result<Arc<dyn AgentSubscriptionAdapter>, ProviderError> {
        self.subscription_adapter(agent).ok_or_else(|| {
            ProviderError::new(
                "AGENT_SUBSCRIPTION_UNSUPPORTED",
                format!("{agent} does not support native subscription operations."),
                400,
            )
        })
    }

    pub async fn dispose_subscription_adapters(&self) {
        let adapters = {
            let providers = self
                .providers
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            providers
                .values()
                .filter_map(|provider| provider.subscription_adapter())
                .collect::<Vec<_>>()
        };
        for adapter in adapters {
            adapter.dispose().await;
        }
    }

    fn session_actions_for(&self, session: &AiSession, status: Option<&str>) -> Value {
        self.provider(&session.agent)
            .map(|provider| provider.session_actions_for(session, status))
            .unwrap_or_else(|_| default_provider_actions(status))
    }

    fn actions_for_agent(&self, agent: &str, status: Option<&str>) -> Value {
        self.provider(agent)
            .map(|provider| provider.session_actions(status))
            .unwrap_or_else(|_| default_provider_actions(status))
    }

    pub fn timeline_capabilities(
        &self,
    ) -> controlled_instance_protocol::AiSessionTimelineCapabilities {
        let providers = self
            .providers
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut session_read_agents = Vec::new();
        let mut turn_read_agents = Vec::new();
        let mut live_item_agents = Vec::new();
        let mut tool_activity_agents = Vec::new();
        let mut ordered = providers.values().collect::<Vec<_>>();
        ordered.sort_by_key(|provider| provider_order(provider.agent()));
        for provider in ordered {
            let timeline = provider.timeline_capabilities();
            if timeline.session_read {
                session_read_agents.push(provider.agent().to_string());
            }
            if timeline.turn_read {
                turn_read_agents.push(provider.agent().to_string());
                tool_activity_agents.push(provider.agent().to_string());
            }
            if timeline.live_items {
                live_item_agents.push(provider.agent().to_string());
            }
        }
        controlled_instance_protocol::AiSessionTimelineCapabilities {
            session_read_agents,
            turn_read_agents,
            live_item_agents,
            tool_activity_agents,
        }
    }

    async fn lock_for_session(&self, session_id: &str) -> Arc<Mutex<()>> {
        let mut locks = self.session_locks.lock().await;
        locks
            .entry(session_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    pub async fn create_session(
        self: &Arc<Self>,
        input: AiSessionCreateInput,
    ) -> Result<AiSessionCreateResult, ProviderError> {
        self.create_managed_session(input, AiSessionManagedCreateOptions::default())
            .await
    }

    pub async fn create_managed_session(
        self: &Arc<Self>,
        input: AiSessionCreateInput,
        mut options: AiSessionManagedCreateOptions,
    ) -> Result<AiSessionCreateResult, ProviderError> {
        if !message_input_has_content(&input.message) {
            return Err(ProviderError::new(
                "AI_SESSION_MESSAGE_EMPTY",
                "A message, attachment, or reference is required.",
                400,
            ));
        }
        if input.cwd.runtime_path_type != "runtime-path" {
            return Err(ProviderError::new(
                "AI_SESSION_RUNTIME_PATH_INVALID",
                "AI session cwd must be a runtime-path.",
                400,
            ));
        }
        if input
            .model_selection
            .as_ref()
            .is_some_and(|selection| !selection.is_allowed_for_agent(&input.agent))
        {
            return Err(ProviderError::conflict(
                "AI_SESSION_MODEL_SELECTION_UNSUPPORTED",
                format!(
                    "{} does not support the selected built-in model provider.",
                    input.agent
                ),
            ));
        }
        if options.agent_tools.is_none() {
            options.agent_tools = self
                .resolve_story_agent_tools(&input.agent, input.story_id.as_deref())
                .await;
        }
        options.agent_tools = with_browser_agent_tools(options.agent_tools);
        let cwd = canonical_directory(&input.cwd.path)?;
        let runtime_workspace_roots = if options.runtime_workspace_roots.is_empty() {
            vec![cwd.clone()]
        } else {
            options
                .runtime_workspace_roots
                .iter()
                .map(|root| canonical_directory(&root.display().to_string()))
                .collect::<Result<Vec<_>, _>>()?
        };
        let fingerprint = create_fingerprint(&input, &options)?;
        let Some(client_request_id) = input.message.client_request_id.clone() else {
            return self
                .perform_create(input, options, cwd, runtime_workspace_roots)
                .await;
        };
        let mut pending_creates = self.pending_creates.lock().await;
        if let Some(completed) = self
            .completed_creates
            .lock()
            .await
            .get(client_request_id.as_str())
        {
            if completed
                .fingerprint
                .as_deref()
                .is_some_and(|expected| expected != fingerprint)
            {
                return Err(ProviderError::conflict(
                    "AI_SESSION_CREATE_REQUEST_CONFLICT",
                    "The client request ID was already used with different session creation input.",
                ));
            }
            return Ok(AiSessionCreateResult {
                disposition: "already-created".to_string(),
                ..completed.result.clone()
            });
        }
        if let Some((known_fingerprint, operation)) =
            pending_creates.get(client_request_id.as_str()).cloned()
        {
            if known_fingerprint != fingerprint {
                return Err(ProviderError::conflict(
                    "AI_SESSION_CREATE_REQUEST_CONFLICT",
                    "The client request ID was already used with different session creation input.",
                ));
            }
            drop(pending_creates);
            return operation.await;
        }
        let controller = self.clone();
        let operation_client_request_id = client_request_id.clone();
        let operation_fingerprint = fingerprint.clone();
        let operation = async move {
            let result = controller
                .perform_create(input, options, cwd, runtime_workspace_roots)
                .await;
            if let Ok(created) = &result {
                controller.completed_creates.lock().await.insert(
                    operation_client_request_id.clone(),
                    CompletedCreateOperation {
                        client_request_id: operation_client_request_id.clone(),
                        fingerprint: Some(operation_fingerprint),
                        result: created.clone(),
                    },
                );
                controller.persist_completed_creates().await;
            }
            controller
                .pending_creates
                .lock()
                .await
                .remove(&operation_client_request_id);
            result
        }
        .boxed()
        .shared();
        pending_creates.insert(client_request_id, (fingerprint, operation.clone()));
        drop(pending_creates);
        // The coordinator owns creation, including materialization timeout and
        // compensation. A disconnected request must not stop polling the shared
        // operation, leave the create lock held, or postpone durable completion.
        tokio::spawn(operation.clone());
        operation.await
    }

    async fn perform_create(
        self: &Arc<Self>,
        input: AiSessionCreateInput,
        options: AiSessionManagedCreateOptions,
        cwd: PathBuf,
        runtime_workspace_roots: Vec<PathBuf>,
    ) -> Result<AiSessionCreateResult, ProviderError> {
        let _guard = self.create_lock.lock().await;
        let provider = self.provider(&input.agent)?;
        if input
            .reasoning_effort
            .as_deref()
            .is_some_and(|effort| !effort.is_empty())
            && !provider
                .capability()
                .reasoning_effort
                .is_some_and(|capability| capability.select_at_create)
        {
            return Err(ProviderError::conflict(
                "AI_SESSION_REASONING_EFFORT_UNSUPPORTED",
                format!(
                    "{} does not support selecting reasoning effort at creation.",
                    input.agent
                ),
            ));
        }
        let model_selection = self.resolve_model_selection(
            &input.agent,
            input.model_selection.as_ref(),
            AiSessionModelSelectionIntent::Target,
        )?;
        if input.model_selection.is_some() && model_selection.is_none() {
            return Err(ProviderError::new(
                "AI_SESSION_MODEL_SELECTION_UNAVAILABLE",
                "Model selection is unavailable.",
                409,
            ));
        }
        let sender_control_plane_id = options.sender_control_plane_id.clone();
        let created = provider
            .create_session(ProviderCreateInput {
                cwd: cwd.clone(),
                runtime_workspace_roots,
                permission_mode: input.message.permission_mode,
                model_selection: model_selection.clone(),
                reasoning_effort: input.reasoning_effort.clone(),
                story_agent_tools: options.agent_tools,
                appended_prompt: options.appended_prompt,
            })
            .await?;
        if created.provider_session_id.trim().is_empty() {
            return Err(ProviderError::bad_gateway(
                "AI_SESSION_CREATE_INVALID_RESPONSE",
                "Provider returned an invalid Direct AI session identity.",
            ));
        }
        let mut existing = self.runtime.list().into_iter().find(|session| {
            session.agent == input.agent
                && session.provider_session_id.as_deref()
                    == Some(created.provider_session_id.as_str())
        });
        if let Some(session) = existing.as_ref() {
            if session.creation_source != "ai-session" {
                self.compensate_created_session(
                    provider.as_ref(),
                    &created.provider_session_id,
                    Some(&session.id),
                )
                .await;
                return Err(materialization_failed(
                    "Direct AI session could not be projected.",
                ));
            }
            let model_selection_value = created
                .model_selection
                .clone()
                .or(model_selection.clone())
                .and_then(|selection| serde_json::to_value(selection).ok());
            let reasoning_effort = created
                .reasoning_effort
                .clone()
                .or_else(|| input.reasoning_effort.clone());
            existing = Some(self.runtime.update(&session.id, |session| {
                if let Some(cwd_folder_id) = input.cwd_folder_id.as_ref() {
                    if session.cwd_folder_id.as_ref() != Some(cwd_folder_id) {
                        session.cwd_folder_id = Some(cwd_folder_id.clone());
                    }
                }
                if let Some(story_id) = input.story_id.as_ref() {
                    if session.story_id.as_ref() != Some(story_id) {
                        session.story_id = Some(story_id.clone());
                    }
                }
                if let Some(selection) = model_selection_value.as_ref() {
                    if session.model_selection.as_ref() != Some(selection) {
                        session.model_selection = Some(selection.clone());
                    }
                }
                if let Some(effort) = reasoning_effort.as_ref() {
                    if session.reasoning_effort.as_ref() != Some(effort) {
                        session.reasoning_effort = Some(effort.clone());
                    }
                }
                Ok(true)
            })?);
        }
        if existing.is_none() {
            let id = mint_entity_id("ses");
            let started_at = now_iso();
            let actions = self.actions_for_agent(&input.agent, None);
            let session = AiSession {
                id,
                agent: input.agent.clone(),
                creation_source: "ai-session".to_string(),
                app_session_id: None,
                app_id: Some(if input.agent == "codex" {
                    "codex-app-server".to_string()
                } else {
                    input.agent.clone()
                }),
                provider_session_id: Some(created.provider_session_id.clone()),
                lineage: None,
                provider_meta: None,
                model_selection: serde_json::to_value(
                    created.model_selection.clone().or(model_selection),
                )
                .ok()
                .filter(|value| !value.is_null()),
                reasoning_effort: created
                    .reasoning_effort
                    .clone()
                    .or(input.reasoning_effort.clone()),
                story_id: input.story_id.clone(),
                color_tags: None,
                pinned: false,
                app_binding_keys: None,
                actions: Some(actions),
                active_turn_id: None,
                title: None,
                cwd: Some(created.cwd.display().to_string()),
                cwd_folder_id: input.cwd_folder_id.clone(),
                user_prompt: None,
                turns: None,
                status: "idle".to_string(),
                phase: "unknown".to_string(),
                summary: None,
                last_message: None,
                last_message_item_id: None,
                last_message_control_plane_id: None,
                current_tool: None,
                tool_calls_since_last_message: 0,
                sub_agents: Vec::new(),
                goal: None,
                transcript_path: None,
                transcript_size: None,
                started_at,
                updated_at: now_iso(),
                completed_at: None,
                error: None,
                counters: Default::default(),
                queue: AiSessionQueue::default(),
                next_input_suggestion: None,
                next_input_suggestion_error: None,
                unread: false,
            };
            existing = Some(self.runtime.save(session)?);
        }
        let session = existing.expect("created session");
        let timeout = options
            .materialization_timeout
            .unwrap_or(std::time::Duration::from_secs(15));
        let send_result = match tokio::time::timeout(
            timeout,
            self.send_prepared(
                &session,
                ProviderMessageInput::from_wire(&input.message)
                    .with_sender(sender_control_plane_id.as_deref()),
                false,
                false,
            ),
        )
        .await
        {
            Ok(Ok(result)) => result,
            Ok(Err(error)) => {
                self.compensate_created_session(
                    provider.as_ref(),
                    &created.provider_session_id,
                    Some(&session.id),
                )
                .await;
                return Err(materialization_failed(error.message));
            }
            Err(_) => {
                self.compensate_created_session(
                    provider.as_ref(),
                    &created.provider_session_id,
                    Some(&session.id),
                )
                .await;
                return Err(materialization_failed(format!(
                    "Provider materialization timed out after {}ms.",
                    timeout.as_millis()
                )));
            }
        };
        let result = AiSessionCreateResult {
            disposition: "created".to_string(),
            ai_session_id: send_result.session.id.clone(),
            provider_session_id: created.provider_session_id.clone(),
            creation_source: "ai-session".to_string(),
        };
        self.notify_change();
        Ok(result)
    }

    async fn compensate_created_session(
        &self,
        provider: &dyn AiSessionControlProvider,
        provider_session_id: &str,
        session_id: Option<&str>,
    ) {
        if let Some(session_id) = session_id {
            if self.runtime.remove(session_id).ok().flatten().is_some() {
                // Provider events may already have published this projection while
                // the first turn was pending. Invalidate it after compensation too.
                self.notify_change();
            }
        }
        if provider.delete_session(provider_session_id).await.is_err() {
            let _ = provider.archive_session(provider_session_id).await;
        }
        let _ = provider.unsubscribe_session(provider_session_id).await;
    }

    pub async fn send_message(
        self: &Arc<Self>,
        session_id: &str,
        input: ProviderMessageInput,
    ) -> Result<AiSessionActionResult, ProviderError> {
        self.send_message_with_steering(session_id, input, false)
            .await
    }

    pub async fn send_message_with_steering(
        self: &Arc<Self>,
        session_id: &str,
        input: ProviderMessageInput,
        steer_when_busy: bool,
    ) -> Result<AiSessionActionResult, ProviderError> {
        let Some(client_request_id) = input.message.client_request_id.clone() else {
            let controller = self.clone();
            let operation_session_id = session_id.to_string();
            let operation = async move {
                let session_lock = controller.lock_for_session(&operation_session_id).await;
                let _guard = session_lock.lock().await;
                let session = controller.require_session(&operation_session_id)?;
                let previous_revision = controller.runtime.revision();
                let result = controller
                    .send_prepared(&session, input, true, steer_when_busy)
                    .await;
                controller.notify_if_runtime_changed(previous_revision);
                Ok(result?)
            }
            .boxed()
            .shared();
            // The public send API also permits requests without an idempotency
            // key. Their provider acknowledgement still belongs to this owner.
            tokio::spawn(operation.clone());
            return operation.await;
        };
        let fingerprint = send_fingerprint(session_id, &input, steer_when_busy);
        let mut pending_sends = self.pending_sends.lock().await;
        if let Some((known_fingerprint, operation)) =
            pending_sends.get(client_request_id.as_str()).cloned()
        {
            if known_fingerprint != fingerprint {
                return Err(send_request_conflict());
            }
            drop(pending_sends);
            return operation.await;
        }
        let controller = self.clone();
        let operation_session_id = session_id.to_string();
        let operation_client_request_id = client_request_id.clone();
        let operation_fingerprint = fingerprint.clone();
        let owned_input = input;
        let operation = async move {
            let session_lock = controller.lock_for_session(&operation_session_id).await;
            let _guard = session_lock.lock().await;
            if let Some((known_fingerprint, result)) = controller
                .completed_sends
                .lock()
                .await
                .get(operation_client_request_id.as_str())
                .cloned()
            {
                controller
                    .pending_sends
                    .lock()
                    .await
                    .remove(&operation_client_request_id);
                if known_fingerprint != operation_fingerprint {
                    return Err(send_request_conflict());
                }
                return Ok(result);
            }
            let session = match controller.require_session(&operation_session_id) {
                Ok(session) => session,
                Err(error) => {
                    controller
                        .pending_sends
                        .lock()
                        .await
                        .remove(&operation_client_request_id);
                    return Err(error);
                }
            };
            let previous_revision = controller.runtime.revision();
            let result = controller
                .send_prepared(&session, owned_input, true, steer_when_busy)
                .await;
            if let Ok(sent) = &result {
                controller.completed_sends.lock().await.insert(
                    operation_client_request_id.clone(),
                    (operation_fingerprint, sent.clone()),
                );
            }
            controller
                .pending_sends
                .lock()
                .await
                .remove(&operation_client_request_id);
            controller.notify_if_runtime_changed(previous_revision);
            result
        }
        .boxed()
        .shared();
        pending_sends.insert(client_request_id, (fingerprint, operation.clone()));
        drop(pending_sends);
        // Keep processing provider success/failure and releasing the session
        // lock even if every HTTP waiter disconnects, as for owned creation.
        tokio::spawn(operation.clone());
        operation.await
    }

    pub async fn with_trigger_dispatch_gate<T, E, F, Fut>(
        self: &Arc<Self>,
        session_id: &str,
        operation: F,
    ) -> Result<Result<T, E>, ProviderError>
    where
        F: FnOnce(TriggerDispatchGate) -> Fut + Send,
        Fut: Future<Output = Result<T, E>> + Send,
        T: Send,
        E: Send,
    {
        let session_lock = self.lock_for_session(session_id).await;
        let guard = session_lock.lock_owned().await;
        let session = self.require_session(session_id)?;
        self.assert_no_pending_settings(&session.id).await?;
        let busy = is_session_busy(&session);
        let steer_supported = self.provider(&session.agent)?.capability().actions.steer;
        let gate = TriggerDispatchGate {
            controller: self.clone(),
            _guard: guard,
            has_pending_user_queue: has_pending_user_queue(&session),
            session,
            busy,
            steer_supported,
            dispatched: false,
        };
        Ok(operation(gate).await)
    }

    pub async fn with_session_gate<T, F, Fut>(self: &Arc<Self>, session_id: &str, operation: F) -> T
    where
        F: FnOnce() -> Fut + Send,
        Fut: Future<Output = T> + Send,
        T: Send,
    {
        let session_lock = self.lock_for_session(session_id).await;
        let _guard = session_lock.lock().await;
        operation().await
    }

    pub async fn read_session(
        &self,
        agent: &str,
        provider_session_id: &str,
    ) -> Result<Option<crate::ProviderSessionSnapshot>, ProviderError> {
        self.provider(agent)?
            .read_session(provider_session_id)
            .await
    }

    pub async fn resume_archived(
        &self,
        item: AiSessionHistoryItem,
        previous: Option<&AiSession>,
        model_selection: Option<AiSessionModelSelection>,
        model_selection_intent: AiSessionModelSelectionIntent,
        reasoning_effort: Option<String>,
    ) -> Result<AiSessionResumeResult, ProviderError> {
        if model_selection
            .as_ref()
            .is_some_and(|selection| !selection.is_allowed_for_agent(&item.agent))
        {
            return Err(ProviderError::conflict(
                "AI_SESSION_MODEL_SELECTION_UNSUPPORTED",
                format!(
                    "{} does not support the selected built-in model provider.",
                    item.agent
                ),
            ));
        }
        let model_selection = match model_selection.as_ref() {
            Some(selection) => {
                self.resolve_model_selection(&item.agent, Some(selection), model_selection_intent)?
            }
            None => None,
        };
        if model_selection_intent == AiSessionModelSelectionIntent::Target
            && model_selection.is_none()
        {
            return Err(ProviderError::new(
                "AI_SESSION_MODEL_SELECTION_UNAVAILABLE",
                "Model selection is unavailable.",
                409,
            ));
        }
        let provider = self.provider(&item.agent)?;
        let restored_model_selection = model_selection
            .clone()
            .or_else(|| {
                item.model_selection
                    .clone()
                    .and_then(|value| serde_json::from_value(value).ok())
            })
            .and_then(|value| serde_json::to_value(value).ok());
        let restored_reasoning_effort = reasoning_effort.clone().or(item.reasoning_effort.clone());
        let session = AiSession::from_history_item(
            &item,
            previous,
            restored_model_selection,
            restored_reasoning_effort,
        );
        let saved = self.runtime.save(session)?;
        let story_agent_tools = self
            .resolve_story_agent_tools(&item.agent, item.story_id.as_deref())
            .await;
        let story_agent_tools = with_browser_agent_tools(story_agent_tools);
        let resumed = match provider
            .resume_session_with_story_tools(&saved, story_agent_tools)
            .await
        {
            Ok(result) => result,
            Err(error) => {
                let _ = self.runtime.remove(&saved.id);
                return Err(error);
            }
        };
        if model_selection_intent == AiSessionModelSelectionIntent::Target
            && model_selection.is_some()
            && resumed.model_selection.as_ref() != model_selection.as_ref()
        {
            let _ = self.runtime.remove(&saved.id);
            return Err(ProviderError::new(
                "AI_SESSION_RESUME_UNAVAILABLE",
                "Provider resumed the session with a different model selection.",
                409,
            ));
        }
        let updated = self.runtime.update(&saved.id, |session| {
            if let Some(selection) = resumed.model_selection {
                session.model_selection = serde_json::to_value(selection).ok();
            }
            if let Some(effort) = resumed.reasoning_effort {
                session.reasoning_effort = Some(effort);
            }
            session.status = "idle".to_string();
            session.phase = "unknown".to_string();
            session.actions = Some(self.session_actions_for(session, None));
            Ok(true)
        })?;
        self.notify_change();
        Ok(AiSessionResumeResult {
            disposition: "resumed".to_string(),
            ai_session_id: updated.id,
            provider_session_id: updated
                .provider_session_id
                .unwrap_or(item.provider_session_id),
            app_session_id: None,
            creation_source: updated.creation_source,
        })
    }

    pub async fn fork_provider_session(
        &self,
        source_session_id: &str,
        input: ProviderForkInput,
    ) -> Result<ProviderForkCreation, ProviderError> {
        let source = self.require_session(source_session_id)?;
        let source_selection = source
            .model_selection
            .clone()
            .and_then(|value| serde_json::from_value::<AiSessionModelSelection>(value).ok());
        let resolved_source_selection = match source_selection.as_ref() {
            Some(selection) => self.resolve_model_selection(
                &source.agent,
                Some(selection),
                AiSessionModelSelectionIntent::Session,
            )?,
            None => None,
        };
        let mut resolved_source = source.clone();
        if let Some(selection) = resolved_source_selection {
            resolved_source.model_selection = serde_json::to_value(selection).ok();
        }
        let source = &resolved_source;
        if source
            .actions
            .as_ref()
            .and_then(|actions| actions.get("fork"))
            .and_then(Value::as_bool)
            != Some(true)
        {
            return Err(ProviderError::conflict(
                "AI_SESSION_FORK_UNSUPPORTED",
                "Fork source does not expose a verified provider capability.",
            ));
        }
        let provider_through_turn_id = if let Some(public_turn_id) =
            input.through_turn_id.as_deref()
        {
            if source.active_turn_id.as_deref() == Some(public_turn_id) && is_session_busy(source) {
                return Err(ProviderError::conflict(
                    "AI_SESSION_FORK_INVALID_TURN_STATE",
                    "An in-progress turn cannot be used as the Fork boundary.",
                ));
            }
            let turn = source
                .turns
                .as_deref()
                .unwrap_or_default()
                .iter()
                .find(|turn| turn.get("id").and_then(Value::as_str) == Some(public_turn_id))
                .ok_or_else(|| {
                    ProviderError::new(
                        "AI_SESSION_FORK_TURN_NOT_FOUND",
                        "Fork turn was not found.",
                        404,
                    )
                })?;
            if matches!(
                turn.get("status").and_then(Value::as_str),
                Some("running" | "waiting")
            ) {
                return Err(ProviderError::conflict(
                    "AI_SESSION_FORK_INVALID_TURN_STATE",
                    "An in-progress turn cannot be used as the Fork boundary.",
                ));
            }
            Some(
                turn.get("providerTurnId")
                    .and_then(Value::as_str)
                    .filter(|value| !value.trim().is_empty())
                    .ok_or_else(|| {
                        ProviderError::new(
                            "AI_SESSION_FORK_TURN_NOT_FOUND",
                            "Fork turn has no provider identity.",
                            409,
                        )
                    })?
                    .to_string(),
            )
        } else {
            None
        };
        let story_agent_tools = match input.story_agent_tools {
            Some(tools) => Some(tools),
            None => {
                self.resolve_story_agent_tools(&source.agent, source.story_id.as_deref())
                    .await
            }
        };
        let story_agent_tools = with_browser_agent_tools(story_agent_tools);
        let provider_input = ProviderForkInput {
            through_turn_id: provider_through_turn_id,
            cwd: input.cwd,
            story_agent_tools,
        };
        let provider = self.provider(&source.agent)?;
        let created = provider.fork_session(source, provider_input).await?;
        if created.provider_session_id == source.provider_session_id.as_deref().unwrap_or_default()
        {
            return Err(ProviderError::bad_gateway(
                "AI_SESSION_FORK_INVALID_RESPONSE",
                "Fork did not create an independent provider session.",
            ));
        }
        Ok(ProviderForkCreation {
            source: source.clone(),
            through_turn_id: input.through_turn_id,
            created,
        })
    }

    pub async fn fork_provider_side_chat(
        &self,
        source_session_id: &str,
        input: ProviderSideChatForkInput,
    ) -> Result<ProviderForkCreation, ProviderError> {
        let source = self.require_session(source_session_id)?;
        if !is_ai_session_root_lineage(source.lineage.as_ref())
            || source
                .provider_session_id
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .is_none()
        {
            return Err(ProviderError::conflict(
                "AI_SESSION_SIDE_CHAT_PARENT_INVALID",
                "Side-chat parent must be an active root AI Session.",
            ));
        }
        if source
            .actions
            .as_ref()
            .and_then(|actions| actions.get("sideChat"))
            .and_then(|side_chat| side_chat.get("ephemeral"))
            .and_then(Value::as_bool)
            != Some(true)
        {
            return Err(ProviderError::conflict(
                "AI_SESSION_SIDE_CHAT_UNSUPPORTED",
                "AI session does not support an ephemeral side chat.",
            ));
        }
        let source_selection = source
            .model_selection
            .clone()
            .and_then(|value| serde_json::from_value::<AiSessionModelSelection>(value).ok());
        let resolved_source_selection = match source_selection.as_ref() {
            Some(selection) => self.resolve_model_selection(
                &source.agent,
                Some(selection),
                AiSessionModelSelectionIntent::Session,
            )?,
            None => None,
        };
        let mut resolved_source = source.clone();
        if let Some(selection) = resolved_source_selection {
            resolved_source.model_selection = serde_json::to_value(selection).ok();
        }
        let source = resolved_source;
        let story_agent_tools = match input.story_agent_tools {
            Some(tools) => Some(tools),
            None => {
                self.resolve_story_agent_tools(&source.agent, source.story_id.as_deref())
                    .await
            }
        };
        let provider = self.provider(&source.agent)?;
        let created = provider
            .fork_side_chat(
                &source,
                ProviderSideChatForkInput {
                    story_agent_tools: with_browser_agent_tools(story_agent_tools),
                },
            )
            .await?;
        if created.provider_session_id.trim().is_empty()
            || created.provider_session_id
                == source.provider_session_id.as_deref().unwrap_or_default()
        {
            return Err(ProviderError::bad_gateway(
                "AI_SESSION_SIDE_CHAT_PROVIDER_UNAVAILABLE",
                "Side chat did not create an independent provider session.",
            ));
        }
        Ok(ProviderForkCreation {
            source,
            through_turn_id: None,
            created,
        })
    }

    pub fn materialize_side_chat_session(
        &self,
        creation: &ProviderForkCreation,
    ) -> Result<AiSessionForkResult, ProviderError> {
        let source = &creation.source;
        let created = &creation.created;
        let parent_provider_session_id = source
            .provider_session_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| {
                ProviderError::conflict(
                    "AI_SESSION_SIDE_CHAT_PARENT_INVALID",
                    "Side-chat parent has no provider identity.",
                )
            })?;
        if let Some(existing) = self.runtime.list().into_iter().find(|session| {
            session.agent == source.agent
                && session.provider_session_id.as_deref()
                    == Some(created.provider_session_id.as_str())
        }) {
            if existing.creation_source != "ai-session"
                || existing.app_session_id.is_some()
                || existing.id == source.id
                || !is_ai_session_side_chat_lineage(existing.lineage.as_ref())
                || ai_session_side_chat_parent_provider_session_id(existing.lineage.as_ref())
                    != Some(parent_provider_session_id)
            {
                return Err(ProviderError::bad_gateway(
                    "AI_SESSION_SIDE_CHAT_PROJECTION_FAILED",
                    "Side chat did not materialize with the expected parent lineage.",
                ));
            }
            return Ok(AiSessionForkResult {
                disposition: "already-created".to_string(),
                ai_session_id: existing.id,
                provider_session_id: created.provider_session_id.clone(),
                creation_source: "ai-session".to_string(),
            });
        }
        let id = mint_entity_id("ses");
        let session = AiSession {
            id: id.clone(),
            agent: source.agent.clone(),
            creation_source: "ai-session".to_string(),
            app_session_id: None,
            app_id: Some(if source.agent == "codex" {
                "codex-app-server".to_string()
            } else {
                source.agent.clone()
            }),
            provider_session_id: Some(created.provider_session_id.clone()),
            lineage: Some(json!({
                "kind": "side-chat",
                "parentProviderSessionId": parent_provider_session_id,
            })),
            provider_meta: None,
            model_selection: created
                .model_selection
                .clone()
                .or_else(|| {
                    source
                        .model_selection
                        .clone()
                        .and_then(|value| serde_json::from_value(value).ok())
                })
                .and_then(|selection| serde_json::to_value(selection).ok()),
            reasoning_effort: created
                .reasoning_effort
                .clone()
                .or_else(|| source.reasoning_effort.clone()),
            story_id: source.story_id.clone(),
            color_tags: None,
            pinned: false,
            app_binding_keys: None,
            actions: Some(self.actions_for_agent(&source.agent, None)),
            active_turn_id: None,
            title: None,
            cwd: Some(created.cwd.display().to_string()),
            cwd_folder_id: source.cwd_folder_id.clone(),
            user_prompt: None,
            turns: None,
            status: "idle".to_string(),
            phase: "unknown".to_string(),
            summary: None,
            last_message: None,
            last_message_item_id: None,
            last_message_control_plane_id: None,
            current_tool: None,
            tool_calls_since_last_message: 0,
            sub_agents: Vec::new(),
            goal: None,
            transcript_path: None,
            transcript_size: None,
            started_at: now_iso(),
            updated_at: now_iso(),
            completed_at: None,
            error: None,
            counters: Default::default(),
            queue: AiSessionQueue::default(),
            next_input_suggestion: None,
            next_input_suggestion_error: None,
            unread: false,
        };
        self.runtime.save(session)?;
        self.notify_change();
        Ok(AiSessionForkResult {
            disposition: "created".to_string(),
            ai_session_id: id,
            provider_session_id: created.provider_session_id.clone(),
            creation_source: "ai-session".to_string(),
        })
    }

    pub fn materialize_fork_session(
        &self,
        creation: &ProviderForkCreation,
        snapshot: Option<crate::ProviderSessionSnapshot>,
    ) -> Result<AiSessionForkResult, ProviderError> {
        let source = &creation.source;
        let created = &creation.created;
        let apply_fork_context = |session: &mut AiSession| {
            if let Some(snapshot) = snapshot {
                crate::provider_snapshot::apply_snapshot(session, snapshot);
            }
            session.lineage = Some(json!({
                "kind": "fork",
                "parentProviderSessionId": source.provider_session_id,
                "throughTurnId": creation.through_turn_id,
            }));
            session.story_id.clone_from(&source.story_id);
            session.cwd_folder_id.clone_from(&source.cwd_folder_id);
            if let Some(title) = source
                .title
                .as_deref()
                .map(str::trim)
                .filter(|title| !title.is_empty())
            {
                session.title = Some(title.to_string());
            }
            session.actions = Some(self.session_actions_for(session, Some(&session.status)));
        };
        if let Some(existing) = self
            .runtime
            .get_by_provider_session_id(&source.agent, &created.provider_session_id)
        {
            if existing.creation_source != "ai-session"
                || existing.app_session_id.is_some()
                || source.provider_session_id.as_deref()
                    == Some(created.provider_session_id.as_str())
            {
                return Err(ProviderError::bad_gateway(
                    "AI_SESSION_FORK_INVALID_RESPONSE",
                    "Fork did not materialize as an independent Direct AI Session.",
                ));
            }
            let updated = self.runtime.update(&existing.id, |session| {
                apply_fork_context(session);
                Ok(*session != existing)
            })?;
            if updated != existing {
                self.notify_change();
            }
            return Ok(AiSessionForkResult {
                disposition: "already-created".to_string(),
                ai_session_id: existing.id,
                provider_session_id: created.provider_session_id.clone(),
                creation_source: "ai-session".to_string(),
            });
        }
        let id = mint_entity_id("ses");
        let mut session = AiSession {
            id: id.clone(),
            agent: source.agent.clone(),
            creation_source: "ai-session".to_string(),
            app_session_id: None,
            app_id: Some(if source.agent == "codex" {
                "codex-app-server".to_string()
            } else {
                source.agent.clone()
            }),
            provider_session_id: Some(created.provider_session_id.clone()),
            lineage: None,
            provider_meta: None,
            model_selection: created
                .model_selection
                .clone()
                .or_else(|| {
                    source
                        .model_selection
                        .clone()
                        .and_then(|value| serde_json::from_value(value).ok())
                })
                .and_then(|selection| serde_json::to_value(selection).ok()),
            reasoning_effort: created
                .reasoning_effort
                .clone()
                .or_else(|| source.reasoning_effort.clone()),
            story_id: None,
            color_tags: None,
            pinned: false,
            app_binding_keys: None,
            actions: None,
            active_turn_id: None,
            title: None,
            cwd: Some(created.cwd.display().to_string()),
            cwd_folder_id: None,
            user_prompt: None,
            turns: None,
            status: "idle".to_string(),
            phase: "unknown".to_string(),
            summary: None,
            last_message: None,
            last_message_item_id: None,
            last_message_control_plane_id: None,
            current_tool: None,
            tool_calls_since_last_message: 0,
            sub_agents: Vec::new(),
            goal: None,
            transcript_path: None,
            transcript_size: None,
            started_at: now_iso(),
            updated_at: now_iso(),
            completed_at: None,
            error: None,
            counters: Default::default(),
            queue: AiSessionQueue::default(),
            next_input_suggestion: None,
            next_input_suggestion_error: None,
            unread: false,
        };
        apply_fork_context(&mut session);
        self.runtime.save(session)?;
        self.notify_change();
        Ok(AiSessionForkResult {
            disposition: "created".to_string(),
            ai_session_id: id,
            provider_session_id: created.provider_session_id.clone(),
            creation_source: "ai-session".to_string(),
        })
    }

    pub fn materialize_forked_provider_session(
        &self,
        source_session_id: &str,
        provider_session_id: &str,
        through_turn_id: Option<String>,
        cwd: PathBuf,
        snapshot: Option<crate::ProviderSessionSnapshot>,
    ) -> Result<AiSessionForkResult, ProviderError> {
        let source = self.require_session(source_session_id)?;
        let model_selection = source
            .model_selection
            .clone()
            .and_then(|value| serde_json::from_value(value).ok());
        let reasoning_effort = source.reasoning_effort.clone();
        let creation = ProviderForkCreation {
            source,
            through_turn_id,
            created: ProviderCreateResult {
                provider_session_id: provider_session_id.to_string(),
                cwd,
                model_selection,
                reasoning_effort,
            },
        };
        self.materialize_fork_session(&creation, snapshot)
    }

    pub async fn fork_session(
        &self,
        source_session_id: &str,
        input: ProviderForkInput,
    ) -> Result<AiSessionForkResult, ProviderError> {
        let creation = self.fork_provider_session(source_session_id, input).await?;
        let snapshot = self
            .read_session(
                &creation.source.agent,
                &creation.created.provider_session_id,
            )
            .await?;
        self.materialize_fork_session(&creation, snapshot)
    }

    pub async fn update_model_selection(
        &self,
        session_id: &str,
        selection: AiSessionModelSelection,
    ) -> Result<(), ProviderError> {
        let session_lock = self.lock_for_session(session_id).await;
        let _guard = session_lock.lock().await;
        let session = self.require_session(session_id)?;
        if session.creation_source != "ai-session" {
            return Err(ProviderError::conflict(
                "AI_SESSION_MODEL_SELECTION_UNSUPPORTED",
                "Only Direct AI Sessions support model switching.",
            ));
        }
        if !selection.is_allowed_for_agent(&session.agent) {
            return Err(ProviderError::conflict(
                "AI_SESSION_MODEL_SELECTION_UNSUPPORTED",
                format!(
                    "{} does not support the selected built-in model provider.",
                    session.agent
                ),
            ));
        }
        if is_session_busy(&session) {
            return Err(ProviderError::conflict(
                "AI_SESSION_MODEL_SELECTION_CONFLICT",
                "The model cannot be changed while a turn is active.",
            ));
        }
        let current = session
            .model_selection
            .clone()
            .and_then(|value| serde_json::from_value::<AiSessionModelSelection>(value).ok());
        if current
            .as_ref()
            .is_some_and(|current| current.same_selection(&selection))
        {
            return Ok(());
        }
        let _ = self.provider(&session.agent)?;
        self.begin_pending_settings(&session.id).await?;
        let result = async {
            let changes_provider = current
                .as_ref()
                .is_none_or(|current| !current.same_provider(&selection));
            if changes_provider
                && session.agent == "codex"
                && has_active_codex_descendants(&session, &self.runtime.list())
            {
                return Err(ProviderError::new(
                "AI_SESSION_PROVIDER_SWITCH_HAS_ACTIVE_DESCENDANTS",
                "Provider switching is unavailable for sessions with a live subagent hierarchy.",
                409,
            ));
            }
            let selection = self
                .resolve_model_selection(
                    &session.agent,
                    Some(&selection),
                    AiSessionModelSelectionIntent::Target,
                )?
                .ok_or_else(|| {
                    ProviderError::new(
                        "AI_SESSION_MODEL_SELECTION_UNAVAILABLE",
                        "Model selection is unavailable.",
                        409,
                    )
                })?;
            let provider = self.provider(&session.agent)?;
            let actual = provider
                .update_model_selection(&session, &selection)
                .await?
                .unwrap_or(selection);
            self.runtime.update(&session.id, |session| {
                session.model_selection = serde_json::to_value(actual).ok();
                Ok(true)
            })?;
            self.notify_change();
            Ok(())
        }
        .await;
        self.end_pending_settings(&session.id).await;
        result
    }

    pub async fn update_reasoning_effort(
        &self,
        session_id: &str,
        reasoning_effort: &str,
    ) -> Result<(), ProviderError> {
        let session_lock = self.lock_for_session(session_id).await;
        let _guard = session_lock.lock().await;
        let session = self.require_session(session_id)?;
        if session.creation_source != "ai-session" {
            return Err(ProviderError::conflict(
                "AI_SESSION_REASONING_EFFORT_UNSUPPORTED",
                "Only Direct AI Sessions support reasoning effort changes.",
            ));
        }
        if is_session_busy(&session) {
            return Err(ProviderError::conflict(
                "AI_SESSION_REASONING_EFFORT_CONFLICT",
                "Reasoning effort cannot be changed while a turn is active.",
            ));
        }
        if session.reasoning_effort.as_deref() == Some(reasoning_effort) {
            return Ok(());
        }
        let _ = self.provider(&session.agent)?;
        self.begin_pending_settings(&session.id).await?;
        let result = async {
            let provider = self.provider(&session.agent)?;
            let actual = provider
                .update_reasoning_effort(&session, reasoning_effort)
                .await?
                .unwrap_or_else(|| reasoning_effort.to_string());
            self.runtime.update(&session.id, |session| {
                session.reasoning_effort = Some(actual);
                Ok(true)
            })?;
            self.notify_change();
            Ok(())
        }
        .await;
        self.end_pending_settings(&session.id).await;
        result
    }

    async fn assert_no_pending_settings(&self, session_id: &str) -> Result<(), ProviderError> {
        if self.pending_settings.lock().await.contains(session_id) {
            return Err(ProviderError::conflict(
                "AI_SESSION_MODEL_SELECTION_CONFLICT",
                "A session setting change is already pending.",
            ));
        }
        Ok(())
    }

    async fn begin_pending_settings(&self, session_id: &str) -> Result<(), ProviderError> {
        let mut pending = self.pending_settings.lock().await;
        if !pending.insert(session_id.to_string()) {
            return Err(ProviderError::conflict(
                "AI_SESSION_MODEL_SELECTION_CONFLICT",
                "A session setting change is already pending.",
            ));
        }
        Ok(())
    }

    async fn end_pending_settings(&self, session_id: &str) {
        self.pending_settings.lock().await.remove(session_id);
    }

    async fn send_prepared(
        &self,
        session: &AiSession,
        mut input: ProviderMessageInput,
        allow_queue: bool,
        steer_when_busy: bool,
    ) -> Result<AiSessionActionResult, ProviderError> {
        self.assert_no_pending_settings(&session.id).await?;
        let message = input
            .message
            .message
            .trim_matches(controlled_instance_core::text::is_js_whitespace)
            .to_string();
        if !message_has_content(
            &message,
            &input.message.attachments,
            &input.message.references,
        ) {
            return Err(ProviderError::new(
                "AI_SESSION_MESSAGE_EMPTY",
                "A message, attachment, or reference is required.",
                400,
            ));
        }
        input.message.message = message;
        let staged = self.stage_message(session, &input.message, input.message_id.as_deref())?;
        if allow_queue {
            let mode = if steer_when_busy {
                if is_session_busy(session) {
                    AiSessionSendMode::Steer
                } else {
                    AiSessionSendMode::Immediate
                }
            } else {
                input.message.mode.unwrap_or(AiSessionSendMode::Auto)
            };
            if mode == AiSessionSendMode::Queue
                || (mode == AiSessionSendMode::Auto && is_session_busy(session))
            {
                return self.enqueue(session, &input, &staged);
            }
            if mode == AiSessionSendMode::Steer {
                return self
                    .steer(
                        session,
                        &input,
                        &staged,
                        AttachmentFailurePolicy::Rollback,
                        false,
                    )
                    .await;
            }
            if is_session_busy(session) {
                return Err(ProviderError::conflict(
                    "AI_SESSION_BUSY",
                    "AI session is busy. Queue the message or steer it into the running turn.",
                ));
            }
        }
        self.start(
            session,
            &input,
            &staged,
            AttachmentFailurePolicy::Rollback,
            false,
        )
        .await
    }

    fn normalize_dispatch_input(
        &self,
        _session: &AiSession,
        mut input: ProviderMessageInput,
    ) -> Result<ProviderMessageInput, ProviderError> {
        let message = input
            .message
            .message
            .trim_matches(controlled_instance_core::text::is_js_whitespace)
            .to_string();
        if !message_has_content(
            &message,
            &input.message.attachments,
            &input.message.references,
        ) {
            return Err(ProviderError::new(
                "AI_SESSION_MESSAGE_EMPTY",
                "A message, attachment, or reference is required.",
                400,
            ));
        }
        input.message.message = message;
        Ok(input)
    }

    fn stage_message(
        &self,
        session: &AiSession,
        input: &AiSessionMessageInput,
        message_id: Option<&str>,
    ) -> Result<StagedAiSessionMessageAttachments, ProviderError> {
        let message_id = message_id
            .map(str::to_string)
            .unwrap_or_else(|| format!("msg_{}", &Uuid::new_v4().simple().to_string()[..24]));
        let mut attachments = Vec::new();
        let mut draft_ids = Vec::new();
        for attachment in &input.attachments {
            match &attachment.source {
                AiSessionAttachmentSourceInput::Inline { encoding, data } => {
                    if encoding != "base64" {
                        return Err(ProviderError::new(
                            "AI_SESSION_ATTACHMENT_INVALID",
                            "Inline attachments must use base64 encoding.",
                            400,
                        ));
                    }
                    let bytes =
                        base64::Engine::decode(&base64::engine::general_purpose::STANDARD, data)
                            .map_err(|_| {
                                ProviderError::new(
                                    "AI_SESSION_ATTACHMENT_INVALID",
                                    "Inline attachment data is not valid base64.",
                                    400,
                                )
                            })?;
                    attachments.push(AiSessionMessageAttachmentInput::Inline {
                        id: attachment.id.clone(),
                        kind: attachment_required_kind(attachment)?,
                        name: attachment_required_name(attachment)?,
                        mime: attachment_required_mime(attachment)?,
                        size: attachment.size.unwrap_or(bytes.len() as u64),
                        data: bytes,
                    });
                }
                AiSessionAttachmentSourceInput::RuntimePath { path } => {
                    let size = attachment.size.ok_or_else(|| {
                        ProviderError::new(
                            "AI_SESSION_ATTACHMENT_INVALID",
                            "Runtime path attachments require a declared size.",
                            400,
                        )
                    })?;
                    attachments.push(AiSessionMessageAttachmentInput::RuntimePath {
                        id: attachment.id.clone(),
                        kind: attachment_required_kind(attachment)?,
                        name: attachment_required_name(attachment)?,
                        mime: attachment_required_mime(attachment)?,
                        size,
                        path: PathBuf::from(path),
                    })
                }
                AiSessionAttachmentSourceInput::UploadRef => draft_ids.push(attachment.id.clone()),
            }
        }
        let staged = self
            .attachments
            .stage_message(StageMessageAttachmentsInput {
                session_id: session.id.clone(),
                message_id: message_id.clone(),
                attachments,
                retained_attachment_ids: Vec::new(),
                runtime_path_root: session.cwd.as_deref().map(PathBuf::from),
                draft_scope_type: (!draft_ids.is_empty())
                    .then_some(AiSessionAttachmentScopeType::Session),
                draft_scope_id: (!draft_ids.is_empty()).then(|| session.id.clone()),
                draft_attachment_ids: draft_ids,
            })
            .map_err(|error| ProviderError::new(error.code, error.message, error.status_code))?;
        Ok(staged)
    }

    fn enqueue(
        &self,
        session: &AiSession,
        input: &ProviderMessageInput,
        staged: &StagedAiSessionMessageAttachments,
    ) -> Result<AiSessionActionResult, ProviderError> {
        let attachments = staged
            .provider_attachments
            .iter()
            .map(|attachment| serde_json::to_value(&attachment.meta))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| {
                ProviderError::new("AI_SESSION_PERSISTENCE_FAILED", error.to_string(), 500)
            })?;
        let references = input
            .message
            .references
            .iter()
            .map(|reference| {
                json!({
                    "kind": reference.kind,
                    "name": reference.name,
                    "path": reference.path,
                })
            })
            .collect();
        let queued = self
            .runtime
            .enqueue_annotated_message(
                &session.id,
                &input.message.message,
                attachments,
                references,
                input
                    .message
                    .permission_mode
                    .map(AiSessionPermissionMode::as_str),
                Some(&staged.message_id),
                &input.message.mentions,
                input.trigger.as_ref(),
                input.sender_control_plane_id.as_deref(),
            )?
            .ok_or_else(|| {
                ProviderError::new("AI_SESSION_NOT_FOUND", "AI session not found.", 404)
            })?;
        Ok(AiSessionActionResult {
            session: queued.session,
            provider: session.agent.clone(),
            action: ProviderAction {
                action: "queue".to_string(),
                queue_id: Some(queued.queue_id),
                ..ProviderAction::simple("queue")
            },
        })
    }

    async fn start(
        &self,
        session: &AiSession,
        input: &ProviderMessageInput,
        staged: &StagedAiSessionMessageAttachments,
        failure_policy: AttachmentFailurePolicy,
        forbid_queued_result: bool,
    ) -> Result<AiSessionActionResult, ProviderError> {
        // Provider lookup/admission is outside the attempted operation, as
        // in the source controller. Only an attempted send owns compensation.
        let provider = self.provider(&session.agent)?;
        let result = async {
            let dispatch =
                self.prepare_provider_dispatch(&session.id, &input.message.references)?;
            let references = self
                .validate_references(session, &dispatch.references)
                .await?;
            let requested_selection = session
                .model_selection
                .clone()
                .and_then(|value| serde_json::from_value::<AiSessionModelSelection>(value).ok());
            let resolved_selection = match requested_selection.as_ref() {
                Some(selection) => self.resolve_model_selection(
                    &session.agent,
                    Some(selection),
                    AiSessionModelSelectionIntent::Session,
                )?,
                None => None,
            };
            let mut normalized_session = session.clone();
            if let Some(selection) = resolved_selection {
                normalized_session.model_selection = serde_json::to_value(selection).ok();
            }
            let session = &normalized_session;
            let mut provider_input = input.clone();
            provider_input.message.references = references;
            apply_provider_dispatch_context(&mut provider_input, dispatch.context.as_deref());
            let message = provider_message(&provider_input, staged);
            let action = provider.start_message(session, message).await?;
            if forbid_queued_result && action.action == "queue" {
                return Err(trigger_queue_forbidden());
            }
            let updated = self.apply_action_ack(
                session,
                &action,
                &input.message.message,
                &staged.message_id,
                &staged.attachments,
                &input.message.mentions,
                input.trigger.as_ref(),
                input.sender_control_plane_id.as_deref(),
            );
            provider.message_acknowledged(session, &action, updated.is_ok());
            let updated = updated?;
            // The provider has accepted this message. Preserve its authoritative
            // acknowledgement if publishing the local attachment owner fails.
            self.attachments.commit_message(
                &session.id,
                &staged.message_id,
                action.provider_turn_id.as_deref(),
            )?;
            Ok(AiSessionActionResult {
                session: updated,
                provider: session.agent.clone(),
                action,
            })
        }
        .await;
        self.finish_message_attempt(session, staged, failure_policy, result)
    }

    async fn steer(
        &self,
        session: &AiSession,
        input: &ProviderMessageInput,
        staged: &StagedAiSessionMessageAttachments,
        failure_policy: AttachmentFailurePolicy,
        forbid_queued_result: bool,
    ) -> Result<AiSessionActionResult, ProviderError> {
        // Provider lookup/admission is outside the attempted operation, as
        // in the source controller. Only an attempted send owns compensation.
        let provider = self.provider(&session.agent)?;
        let result = async {
            if !provider.capability().actions.steer {
                return Err(steer_unsupported(&session.agent));
            }
            let dispatch =
                self.prepare_provider_dispatch(&session.id, &input.message.references)?;
            let references = self
                .validate_references(session, &dispatch.references)
                .await?;
            let mut provider_input = input.clone();
            provider_input.message.references = references;
            apply_provider_dispatch_context(&mut provider_input, dispatch.context.as_deref());
            let message = provider_message(&provider_input, staged);
            let action = provider.steer_message(session, message).await?;
            if forbid_queued_result && action.action == "queue" {
                return Err(trigger_queue_forbidden());
            }
            let updated = self.apply_action_ack(
                session,
                &action,
                &input.message.message,
                &staged.message_id,
                &staged.attachments,
                &input.message.mentions,
                input.trigger.as_ref(),
                input.sender_control_plane_id.as_deref(),
            )?;
            // The provider has accepted this message. Preserve its authoritative
            // acknowledgement if publishing the local attachment owner fails.
            self.attachments.commit_message(
                &session.id,
                &staged.message_id,
                action
                    .provider_turn_id
                    .as_deref()
                    .or(session.active_turn_id.as_deref()),
            )?;
            Ok(AiSessionActionResult {
                session: updated,
                provider: session.agent.clone(),
                action,
            })
        }
        .await;
        self.finish_message_attempt(session, staged, failure_policy, result)
    }

    fn finish_message_attempt(
        &self,
        session: &AiSession,
        staged: &StagedAiSessionMessageAttachments,
        policy: AttachmentFailurePolicy,
        result: Result<AiSessionActionResult, ProviderError>,
    ) -> Result<AiSessionActionResult, ProviderError> {
        if result.is_err() && matches!(policy, AttachmentFailurePolicy::Rollback) {
            // Queue dispatch retains ownership for its own retry; direct sends
            // restore staged attachments to drafts. Preserve the accepted ack.
            if let Err(rollback_error) = self
                .attachments
                .rollback_message(&session.id, &staged.message_id)
            {
                if let Err(error) = &result {
                    tracing::warn!(%error, %rollback_error, "AI session attachment rollback failed");
                }
                return Err(rollback_error.into());
            }
        }
        result
    }

    async fn validate_references(
        &self,
        session: &AiSession,
        references: &[AiSessionReference],
    ) -> Result<Vec<AiSessionReference>, ProviderError> {
        if references.is_empty() {
            return Ok(Vec::new());
        }
        let provider = self.provider(&session.agent)?;
        let mentions = provider.capability().mentions.unwrap_or_default();
        let allow_structured = mentions.skills || mentions.plugins || mentions.apps;
        let resolved = resolve_references(session, references, allow_structured)?;
        if !resolved
            .all
            .iter()
            .any(|reference| matches!(reference.kind.as_str(), "skill" | "app" | "plugin"))
        {
            return Ok(resolved.all);
        }
        let catalog = provider.mention_catalog(session).await?;
        let available = catalog
            .candidates
            .iter()
            .filter(|candidate| matches!(candidate.kind.as_str(), "skill" | "app" | "plugin"))
            .map(|candidate| format!("{}:{}", candidate.kind.as_str(), candidate.path))
            .collect::<HashSet<_>>();
        for reference in &resolved.all {
            if !matches!(reference.kind.as_str(), "skill" | "app" | "plugin") {
                continue;
            }
            let key = format!("{}:{}", reference.kind, reference.path);
            if !available.contains(&key) {
                return Err(ProviderError::new(
                    "AI_SESSION_REFERENCE_UNAVAILABLE",
                    format!(
                        "{} reference is not available in the current {} session: {}",
                        reference.kind, session.agent, reference.name
                    ),
                    409,
                ));
            }
        }
        Ok(resolved.all)
    }

    pub async fn steer_queued_message(
        self: &Arc<Self>,
        session_id: &str,
        queue_id: &str,
    ) -> Result<AiSessionActionResult, ProviderError> {
        let session_lock = self.lock_for_session(session_id).await;
        let _guard = session_lock.lock().await;
        let previous_revision = self.runtime.revision();
        let result = self.steer_queued_message_inner(session_id, queue_id).await;
        self.notify_if_runtime_changed(previous_revision);
        result
    }

    async fn steer_queued_message_inner(
        self: &Arc<Self>,
        session_id: &str,
        queue_id: &str,
    ) -> Result<AiSessionActionResult, ProviderError> {
        let session = self.require_session(session_id)?;
        let item = queued_item(&session, queue_id)?;
        let input = ProviderMessageInput::from_queue_item(&item)?;
        let staged = self.stage_queued_message(&session, &input)?;
        let result = self
            .steer(
                &session,
                &input,
                &staged,
                AttachmentFailurePolicy::Preserve,
                false,
            )
            .await?;
        let updated = self.runtime.remove_queue_item(&session.id, queue_id)?;
        Ok(AiSessionActionResult {
            session: updated,
            provider: result.provider,
            action: ProviderAction {
                action: "steer".to_string(),
                queue_id: Some(queue_id.to_string()),
                ..result.action
            },
        })
    }

    pub async fn send_next_queued_message(
        self: &Arc<Self>,
        session_id: &str,
    ) -> Result<Option<AiSessionActionResult>, ProviderError> {
        let session_lock = self.lock_for_session(session_id).await;
        let _guard = session_lock.lock().await;
        let previous_revision = self.runtime.revision();
        let result = self.send_next_queued_message_inner(session_id).await;
        self.notify_if_runtime_changed(previous_revision);
        result
    }

    async fn send_next_queued_message_inner(
        self: &Arc<Self>,
        session_id: &str,
    ) -> Result<Option<AiSessionActionResult>, ProviderError> {
        let session = self.require_session(session_id)?;
        if is_session_busy(&session) || session.queue.paused.unwrap_or(false) {
            return Ok(None);
        }
        let Some(item) = self.runtime.next_queued_item(session_id) else {
            return Ok(None);
        };
        let queue_id = item.get("id").and_then(Value::as_str).ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_QUEUE_ITEM_NOT_FOUND",
                "Queued message not found.",
                404,
            )
        })?;
        self.runtime
            .set_queue_item_status(session_id, queue_id, "sending", None)?;
        let input = match ProviderMessageInput::from_queue_item(&item) {
            Ok(input) => input,
            Err(error) => {
                self.runtime.set_queue_item_status(
                    session_id,
                    queue_id,
                    "failed",
                    Some(&error.message),
                )?;
                return Err(error);
            }
        };
        let staged = match self.stage_queued_message(&session, &input) {
            Ok(staged) => staged,
            Err(error) => {
                self.runtime.set_queue_item_status(
                    session_id,
                    queue_id,
                    "failed",
                    Some(&error.message),
                )?;
                return Err(error);
            }
        };
        match self
            .start(
                &session,
                &input,
                &staged,
                AttachmentFailurePolicy::Preserve,
                false,
            )
            .await
        {
            Ok(result) => {
                let updated = self.runtime.remove_queue_item(session_id, queue_id)?;
                Ok(Some(AiSessionActionResult {
                    session: updated,
                    provider: result.provider,
                    action: ProviderAction {
                        queue_id: Some(queue_id.to_string()),
                        ..result.action
                    },
                }))
            }
            Err(error) => {
                self.runtime.set_queue_item_status(
                    session_id,
                    queue_id,
                    "failed",
                    Some(&error.message),
                )?;
                Err(error)
            }
        }
    }

    fn stage_queued_message(
        &self,
        session: &AiSession,
        input: &ProviderMessageInput,
    ) -> Result<StagedAiSessionMessageAttachments, ProviderError> {
        let retained_attachment_ids = input
            .attachments
            .iter()
            .map(|attachment| attachment.meta.id.clone())
            .collect::<Vec<_>>();
        let message_id = input
            .message_id
            .clone()
            .or_else(|| {
                self.attachments
                    .message_id_for_attachments(&session.id, &retained_attachment_ids)
            })
            .unwrap_or_else(|| format!("msg_{}", &Uuid::new_v4().simple().to_string()[..24]));
        let retained_attachment_ids = retained_attachment_ids.into_iter().collect();
        self.attachments
            .stage_message(StageMessageAttachmentsInput {
                session_id: session.id.clone(),
                message_id,
                attachments: Vec::new(),
                retained_attachment_ids,
                runtime_path_root: session.cwd.as_deref().map(PathBuf::from),
                draft_scope_type: None,
                draft_scope_id: None,
                draft_attachment_ids: Vec::new(),
            })
            .map_err(|error| ProviderError::new(error.code, error.message, error.status_code))
    }

    pub async fn interrupt(
        &self,
        session_id: &str,
    ) -> Result<AiSessionActionResult, ProviderError> {
        let session_lock = self.lock_for_session(session_id).await;
        let _guard = session_lock.lock().await;
        let previous_revision = self.runtime.revision();
        let result = async {
            let session = self.require_session(session_id)?;
            self.assert_no_pending_settings(&session.id).await?;
            if !is_session_busy(&session) {
                return Err(ProviderError::new(
                    "AI_SESSION_NOT_ACTIVE",
                    "AI session is not active.",
                    400,
                ));
            }
            if session.queue.pending_count > 0 {
                let _ = self.runtime.set_queue_paused(&session.id, true);
            }
            let provider = self.provider(&session.agent)?;
            let action = provider.interrupt(&session).await?;
            let preserves_turn = provider.interrupt_preserves_turn();
            let updated = self.runtime.update(&session.id, |session| {
                let turn_id = session.active_turn_id.clone();
                if preserves_turn {
                    if !is_session_busy(session)
                        || action
                            .turn_id
                            .as_ref()
                            .is_some_and(|turn| turn_id.as_ref() != Some(turn))
                    {
                        return Ok(false);
                    }
                    session.status = "running".to_string();
                    session.phase = "unknown".to_string();
                    session.actions = Some(self.session_actions_for(session, Some("running")));
                    return Ok(true);
                }
                complete_session_turn(
                    session,
                    turn_id.as_deref(),
                    action.provider_turn_id.as_deref(),
                    "completed",
                    &now_iso(),
                    action.completion_text.as_deref(),
                    provider.acknowledgement_source(),
                );
                session.error = None;
                session.actions = Some(self.session_actions_for(session, None));
                Ok(true)
            })?;
            Ok(AiSessionActionResult {
                session: updated,
                provider: session.agent,
                action,
            })
        }
        .await;
        self.notify_if_runtime_changed(previous_revision);
        result
    }

    pub async fn resolve_approval(
        &self,
        session_id: &str,
        decision: &str,
    ) -> Result<AiSessionActionResult, ProviderError> {
        self.resolve_approval_with_request(session_id, decision, None)
            .await
    }

    pub async fn resolve_approval_with_request(
        &self,
        session_id: &str,
        decision: &str,
        approval_request_id: Option<&str>,
    ) -> Result<AiSessionActionResult, ProviderError> {
        if !matches!(decision, "allow" | "deny" | "skip") {
            return Err(ProviderError::new(
                "AI_SESSION_CONTROL_INVALID",
                "Approval decision is invalid.",
                400,
            ));
        }
        let session = self.require_session(session_id)?;
        let provider = self.provider(&session.agent)?;
        let observed_session = &session;
        let observe = |update| -> futures_util::future::BoxFuture<'_, Result<(), ProviderError>> {
            Box::pin(async move {
                let session = observed_session;
                match update {
                    ProviderApprovalUpdate::Resolved => {
                        self.runtime.update(&session.id, |session| {
                            let changed = apply_approval_resolution(session, decision);
                            session.actions =
                                Some(self.session_actions_for(session, Some(&session.status)));
                            Ok(changed)
                        })?;
                        self.notify_change();
                    }
                    ProviderApprovalUpdate::Snapshot(snapshot) => {
                        let provider_session_id =
                            session.provider_session_id.as_deref().ok_or_else(|| {
                                ProviderError::not_found("Provider session identity is missing.")
                            })?;
                        self.apply_adapter_snapshot(&session.agent, provider_session_id, *snapshot)
                            .await?;
                        self.notify_change();
                    }
                }
                Ok(())
            })
        };
        let action = provider
            .resolve_approval_with_request(&session, decision, approval_request_id, &observe)
            .await?;
        let updated = self.require_session(session_id)?;
        Ok(AiSessionActionResult {
            session: updated,
            provider: session.agent,
            action,
        })
    }

    pub async fn rename(&self, session_id: &str, title: &str) -> Result<(), ProviderError> {
        let session = self.require_session(session_id)?;
        let provider = self.provider(&session.agent)?;
        provider.rename_session(&session, title).await?;
        self.runtime.rename(&session.id, title, None)?;
        self.notify_change();
        Ok(())
    }

    pub fn update_story(
        &self,
        session_id: &str,
        story_id: Option<String>,
    ) -> Result<AiSession, ProviderError> {
        let updated = self.runtime.update(session_id, |session| {
            session.story_id = story_id;
            Ok(true)
        })?;
        self.notify_change();
        Ok(updated)
    }

    pub async fn mention_catalog(
        &self,
        session_id: &str,
    ) -> Result<AiSessionMentionCatalog, ProviderError> {
        let session = self.require_session(session_id)?;
        self.provider(&session.agent)?
            .mention_catalog(&session)
            .await
    }

    pub async fn search_mention_files(
        &self,
        session_id: &str,
        query: &str,
    ) -> Result<AiSessionMentionFileSearch, ProviderError> {
        let session = self.require_session(session_id)?;
        self.provider(&session.agent)?
            .search_mention_files(&session, query)
            .await
    }

    pub async fn execute_command(
        &self,
        session_id: &str,
        input: &AiSessionCommandInput,
    ) -> Result<AiSessionCommandResult, ProviderError> {
        if input.command == controlled_instance_protocol::AiSessionCommandName::Rename {
            let title = input
                .argument
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .ok_or_else(|| {
                    ProviderError::new(
                        "AI_SESSION_CONTROL_INVALID",
                        "Rename requires a thread name.",
                        400,
                    )
                })?;
            self.rename(session_id, title).await?;
            return Ok(AiSessionCommandResult {
                command: input.command,
                value: Some(title.to_string()),
                turn_id: None,
            });
        }
        let session = self.require_session(session_id)?;
        self.provider(&session.agent)?
            .execute_command(&session, input)
            .await
    }

    pub async fn archive(
        &self,
        session_id: &str,
        delete: bool,
    ) -> Result<Option<AiSession>, ProviderError> {
        let Some(session) = self.runtime.get(session_id) else {
            return Ok(None);
        };
        let provider = self.provider(&session.agent)?;
        if let (Some(provider_session_id), true) = (
            session.provider_session_id.as_deref(),
            is_session_busy(&session),
        ) {
            let _ = provider.interrupt(&session).await;
            let _ = provider_session_id;
        }
        if let Some(provider_session_id) = session.provider_session_id.as_deref() {
            if delete {
                provider.delete_session(provider_session_id).await?;
            } else if provider.close_detaches_provider_session() {
                // The provider has no restore operation for an archived session.
            } else {
                if session.agent == "codex" {
                    self.assert_no_pending_settings(&session.id).await?;
                }
                provider.archive_session(provider_session_id).await?;
            }
            let _ = provider.unsubscribe_session(provider_session_id).await;
        }
        let removed = self.runtime.remove(&session.id)?;
        self.notify_change();
        Ok(removed)
    }

    pub async fn timeline(&self, session_id: &str) -> Result<AiSessionTimeline, ProviderError> {
        let session = self.require_session(session_id)?;
        self.provider(&session.agent)?.timeline(&session).await
    }

    pub async fn message_delivery_state(
        &self,
        session_id: &str,
        message_id: &str,
    ) -> Option<AiSessionMessageDeliveryState> {
        let session = self.runtime.get(session_id)?;
        if session
            .queue
            .items
            .iter()
            .any(|item| item.get("messageId").and_then(Value::as_str) == Some(message_id))
        {
            return Some(AiSessionMessageDeliveryState::Queued);
        }
        if session
            .turns
            .as_deref()
            .unwrap_or_default()
            .iter()
            .any(|turn| {
                turn.get("userMessages")
                    .and_then(Value::as_array)
                    .is_some_and(|messages| {
                        messages.iter().any(|message| {
                            message.get("id").and_then(Value::as_str) == Some(message_id)
                        })
                    })
            })
        {
            return Some(AiSessionMessageDeliveryState::Written);
        }
        let timeline = self.timeline(session_id).await.ok()?;
        timeline
            .items
            .iter()
            .any(|item| {
                matches!(item, AiSessionTimelineItem::UserMessage { id, .. } if id == message_id)
            })
            .then_some(AiSessionMessageDeliveryState::Written)
    }

    pub async fn turn_timeline(
        &self,
        session_id: &str,
        turn_id: &str,
    ) -> Result<AiSessionTurnTimeline, ProviderError> {
        let session = self.require_session(session_id)?;
        self.provider(&session.agent)?
            .turn_timeline(&session, turn_id)
            .await
    }

    pub async fn tool_activity_window(
        &self,
        session_id: &str,
        turn_id: &str,
    ) -> Result<controlled_instance_protocol::AiSessionToolActivityWindow, ProviderError> {
        let timeline = self.turn_timeline(session_id, turn_id).await?;
        Ok(crate::ai_session_tool_activity_window(&timeline))
    }

    pub async fn drain_queue(self: &Arc<Self>, session_id: &str) {
        {
            let mut draining = self.draining_queues.lock().await;
            if !draining.insert(session_id.to_string()) {
                return;
            }
        }
        loop {
            match self.send_next_queued_message(session_id).await {
                Ok(Some(_)) => {}
                Ok(None) => break,
                Err(_) => break,
            }
        }
        self.draining_queues.lock().await.remove(session_id);
        // Publish the final authoritative state even when the queue is empty or
        // an item fails without changing the runtime revision. Trigger pending
        // dispatch is expected to wake from this change notification.
        self.notify_change();
    }

    fn require_session(&self, session_id: &str) -> Result<AiSession, ProviderError> {
        self.runtime
            .get(session_id)
            .ok_or_else(|| ProviderError::not_found("AI session not found."))
    }

    fn apply_action_ack(
        &self,
        session: &AiSession,
        action: &ProviderAction,
        message: &str,
        message_id: &str,
        user_attachments: &[AiSessionConversationAttachment],
        mentions: &[crate::AiSessionMentionSpan],
        trigger: Option<&AiSessionMessageTrigger>,
        sender_control_plane_id: Option<&str>,
    ) -> Result<AiSession, ProviderError> {
        let source = self.provider(&session.agent)?.acknowledgement_source();
        let now = now_iso();
        let turn_id = action
            .provider_turn_id
            .clone()
            .or_else(|| action.turn_id.clone())
            .or_else(|| session.active_turn_id.clone());
        self.runtime
            .update(&session.id, |session| {
                // A send response confirms acceptance. Realtime observations of
                // that same turn may already contain approval or completion.
                let observed_turn = action.action == "send"
                    && turn_id.as_deref().is_some_and(|id| {
                        session.turns.as_deref().is_some_and(|turns| {
                            turns.iter().any(|turn| {
                                (turn["id"] == id || turn["providerTurnId"] == id)
                                    && turn["status"] != "queued"
                            })
                        })
                    });
                if !observed_turn {
                    session.status = "running".to_string();
                    session.phase = "thinking".to_string();
                    // Match the source reducer: entering an active lifecycle
                    // clears the prior terminal turn's unread marker.
                    session.unread = false;
                    session.completed_at = None;
                    session.error = None;
                }
                session.user_prompt = Some(message.to_string());
                session.last_message_control_plane_id = sender_control_plane_id
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(ToString::to_string);
                session.actions = Some(self.session_actions_for(session, Some(&session.status)));
                if let Some(turn_id) = turn_id.as_deref() {
                    if !observed_turn {
                        session.active_turn_id = Some(turn_id.to_string());
                    }
                    let turns = session.turns.get_or_insert_with(Vec::new);
                    let existing = turns
                        .iter()
                        .any(|turn| turn["id"] == turn_id || turn["providerTurnId"] == turn_id);
                    let turn = ensure_turn(turns, turn_id, &now);
                    let object = turn.as_object_mut().expect("turn object");
                    // A local turn identity does not assert an upstream turn.
                    // Keep providerTurnId absent until the provider supplies it.
                    if !existing && action.provider_turn_id.is_none() {
                        object.remove("providerTurnId");
                    }
                    let prompt_changed = existing
                        && (object.get("userPrompt") != Some(&json!(message))
                            || (!observed_turn
                                && (object.get("status") != Some(&json!("running"))
                                    || object.get("phase") != Some(&json!("thinking")))));
                    if prompt_changed {
                        bump_turn_revision(object);
                    }
                    object.insert("source".to_string(), json!(source));
                    object.insert("userPrompt".to_string(), json!(message));
                    if !observed_turn {
                        object.insert("status".to_string(), json!("running"));
                        object.insert("phase".to_string(), json!("thinking"));
                        object.insert("startedAt".to_string(), json!(now));
                    }
                    object.insert("updatedAt".to_string(), json!(now));
                    let user_messages = object
                        .entry("userMessages")
                        .or_insert_with(|| Value::Array(Vec::new()));
                    if let Some(values) = user_messages.as_array_mut() {
                        let mut user_message = json!({
                            "id": message_id,
                            "text": message,
                            "attachments": user_attachments,
                        });
                        if !mentions.is_empty() {
                            user_message["mentions"] = json!(mentions);
                        }
                        if let Some(trigger) = trigger {
                            user_message["trigger"] = json!(trigger);
                        }
                        values.push(user_message);
                        if values.len() > 100 {
                            values.drain(0..values.len() - 100);
                        }
                    }
                    bump_turn_revision(object);
                }
                Ok(true)
            })
            .map_err(Into::into)
    }

    async fn apply_scoped_provider_event(&self, agent: &str, event: ProviderEvent) -> bool {
        let key = |id: &str| (agent.to_string(), id.to_string());
        let changed = match event {
            #[cfg(test)]
            ProviderEvent::OwnerBarrier { committed } => {
                committed.notify_one();
                false
            }
            ProviderEvent::ThreadDiscovered {
                provider_session_id,
                cwd,
                name,
                model_selection,
                reasoning_effort,
                status,
                phase,
                active_turn_id,
                parent_provider_session_id,
            } => {
                if self.runtime.list().iter().any(|session| {
                    session.agent == agent
                        && session.provider_session_id.as_deref()
                            == Some(provider_session_id.as_str())
                }) {
                    return false;
                }
                let timestamp = now_iso();
                let session = AiSession {
                    id: mint_entity_id("ses"),
                    agent: agent.to_string(),
                    creation_source: "ai-session".to_string(),
                    app_session_id: None,
                    app_id: Some(agent.to_string()),
                    provider_session_id: Some(provider_session_id),
                    lineage: parent_provider_session_id.map(|parent| {
                        json!({
                            "kind": "subagent",
                            "parentProviderSessionId": parent,
                        })
                    }),
                    provider_meta: None,
                    model_selection: model_selection
                        .and_then(|selection| serde_json::to_value(selection).ok()),
                    reasoning_effort,
                    story_id: None,
                    color_tags: None,
                    pinned: false,
                    app_binding_keys: None,
                    actions: Some(self.actions_for_agent(agent, Some(&status))),
                    active_turn_id,
                    title: name,
                    cwd: Some(cwd),
                    cwd_folder_id: None,
                    user_prompt: None,
                    turns: None,
                    status,
                    phase: phase.unwrap_or_else(|| "unknown".to_string()),
                    summary: None,
                    last_message: None,
                    last_message_item_id: None,
                    last_message_control_plane_id: None,
                    current_tool: None,
                    tool_calls_since_last_message: 0,
                    sub_agents: Vec::new(),
                    goal: None,
                    transcript_path: None,
                    transcript_size: None,
                    started_at: timestamp.clone(),
                    updated_at: timestamp,
                    completed_at: None,
                    error: None,
                    counters: Default::default(),
                    queue: AiSessionQueue::default(),
                    next_input_suggestion: None,
                    next_input_suggestion_error: None,
                    unread: false,
                };
                self.runtime.save(session).is_ok()
            }
            ProviderEvent::ThreadSnapshot {
                provider_session_id,
                cwd,
                name,
                model,
                model_provider,
                model_selection,
                reasoning_effort,
                status,
                phase,
            } => {
                let lifecycle_changed = match status.as_str() {
                    "running" | "waiting" => {
                        self.record_sub_agent_lifecycle(
                            agent,
                            &provider_session_id,
                            "running",
                            None,
                        )
                        .await
                    }
                    "failed" => {
                        self.record_sub_agent_lifecycle(
                            agent,
                            &provider_session_id,
                            "errored",
                            None,
                        )
                        .await
                    }
                    "idle" => {
                        self.record_sub_agent_lifecycle(
                            agent,
                            &provider_session_id,
                            "completed",
                            None,
                        )
                        .await
                    }
                    _ => false,
                };
                let session_changed =
                    self.update_by_provider_id(agent, &provider_session_id, |session| {
                        let observed_model = match model_selection {
                            Some(selection) => Some(Some(selection)),
                            None => model
                                .as_deref()
                                .filter(|value| !value.trim().is_empty())
                                .zip(
                                    model_provider
                                        .as_deref()
                                        .filter(|value| !value.trim().is_empty()),
                                )
                                .and_then(|(model, model_provider)| {
                                    self.project_observed_model_selection(
                                        "codex",
                                        model_provider,
                                        model,
                                    )
                                }),
                        };
                        if let Some(cwd) = cwd.as_deref().filter(|value| !value.trim().is_empty()) {
                            session.cwd = Some(cwd.to_string());
                        }
                        if let Some(name) = name.as_deref().filter(|value| !value.trim().is_empty())
                        {
                            session.title = Some(name.to_string());
                        }
                        if let Some(selection) = observed_model {
                            session.model_selection = selection
                                .as_ref()
                                .and_then(|selection| serde_json::to_value(selection).ok());
                        }
                        if let Some(effort) = reasoning_effort.as_deref() {
                            session.reasoning_effort = Some(effort.to_string());
                        }
                        if apply_lifecycle(session, &status) {
                            if let Some(phase) =
                                phase.as_deref().filter(|value| !value.trim().is_empty())
                            {
                                session.phase = phase.to_string();
                            }
                            session.actions =
                                Some(self.session_actions_for(session, Some(&status)));
                        }
                        true
                    });
                lifecycle_changed || session_changed
            }
            ProviderEvent::AdapterSnapshot {
                provider_session_id,
                snapshot,
            } => self
                .apply_adapter_snapshot(agent, &provider_session_id, *snapshot)
                .await
                .unwrap_or(false),
            ProviderEvent::TurnStarted {
                provider_session_id,
                turn_id,
                started_at,
            } => {
                let lifecycle_changed = self
                    .record_sub_agent_lifecycle(agent, &provider_session_id, "running", None)
                    .await;
                let session_changed =
                    self.update_by_provider_id(agent, &provider_session_id, |session| {
                        // A start notification repeating the control acknowledgement carries
                        // no new body content. Preserve its source, clock and revision.
                        if session.active_turn_id.as_deref() == Some(turn_id.as_str())
                            && session.status == "running"
                            && session.phase == "thinking"
                            && session.error.is_none()
                            && session.turns.as_deref().is_some_and(|turns| {
                                turns.iter().any(|turn| {
                                    turn["id"] == turn_id
                                        && turn["status"] == "running"
                                        && turn["phase"] == "thinking"
                                })
                            })
                        {
                            return false;
                        }
                        let timestamp = started_at.unwrap_or_else(now_iso);
                        session.error = None;
                        session.active_turn_id = Some(turn_id.clone());
                        session.status = "running".to_string();
                        session.phase = "thinking".to_string();
                        session.actions = Some(self.session_actions_for(session, Some("running")));
                        let turns = session.turns.get_or_insert_with(Vec::new);
                        let goal = session
                            .goal
                            .as_ref()
                            .filter(|goal| goal.status == AiSessionGoalStatus::Active);
                        let turn = ensure_started_turn(turns, &turn_id, &timestamp, goal);
                        let object = turn.as_object_mut().expect("turn object");
                        object.insert("source".to_string(), json!("realtime"));
                        object.insert("status".to_string(), json!("running"));
                        object.insert("phase".to_string(), json!("thinking"));
                        object.insert("startedAt".to_string(), json!(timestamp));
                        object.insert("updatedAt".to_string(), json!(now_iso()));
                        bump_turn_revision(object);
                        true
                    });
                lifecycle_changed || session_changed
            }
            ProviderEvent::TurnCompleted {
                provider_session_id,
                turn_id,
                status,
                error,
                completed_at,
            } => {
                let lifecycle_status = match status.as_deref() {
                    Some("failed") => "errored",
                    Some("interrupted") => "interrupted",
                    _ => "completed",
                };
                let lifecycle_changed = self
                    .record_sub_agent_lifecycle(
                        agent,
                        &provider_session_id,
                        lifecycle_status,
                        error.as_deref(),
                    )
                    .await;
                let _ = self
                    .tool_activity
                    .lock()
                    .await
                    .get_mut(&key(&provider_session_id))
                    .map(ToolActivityTracker::clear_active_tools);
                let session_changed =
                    self.update_by_provider_id(agent, &provider_session_id, |session| {
                        let turn_id = turn_id.or_else(|| session.active_turn_id.clone());
                        let status = if status.as_deref() == Some("failed") {
                            "failed"
                        } else {
                            "completed"
                        };
                        let changed = complete_session_turn(
                            session,
                            turn_id.as_deref(),
                            turn_id.as_deref(),
                            status,
                            &completed_at.unwrap_or_else(now_iso),
                            None,
                            "realtime",
                        );
                        let error = if status == "failed" { error } else { None };
                        let error_changed = session.error != error;
                        session.error = error;
                        session.actions = Some(self.session_actions_for(session, None));
                        changed || error_changed
                    });
                lifecycle_changed || session_changed
            }
            ProviderEvent::SessionError {
                provider_session_id,
                error,
            } => self.update_by_provider_id(agent, &provider_session_id, |session| {
                session.error = Some(error);
                true
            }),
            ProviderEvent::ContextCompaction {
                provider_session_id,
                turn_id,
                item_id,
                status,
                observed_at,
            } => {
                let timestamp = observed_at.clone().unwrap_or_else(now_iso);
                let tool_activity = self
                    .tool_activity
                    .lock()
                    .await
                    .entry(key(&provider_session_id))
                    .or_default()
                    .compacting(&turn_id, &status, observed_at.as_deref());
                self.update_by_provider_id(agent, &provider_session_id, |session| {
                    session.current_tool = tool_activity.current_tool.clone();
                    let turns = session.turns.get_or_insert_with(Vec::new);
                    let turn = ensure_turn(turns, &turn_id, &timestamp);
                    let object = turn.as_object_mut().expect("turn object");
                    object.insert("providerTurnId".to_string(), json!(turn_id));
                    object.insert("source".to_string(), json!("realtime"));
                    let mut compaction = Map::new();
                    compaction.insert("id".to_string(), json!(item_id));
                    compaction.insert("status".to_string(), json!(status));
                    if status == "running" {
                        if let Some(observed_at) = observed_at.as_deref() {
                            compaction.insert("startedAt".to_string(), json!(observed_at));
                        }
                    } else if let Some(observed_at) = observed_at.as_deref() {
                        compaction.insert("completedAt".to_string(), json!(observed_at));
                    }
                    object.insert(
                        "contextCompactions".to_string(),
                        Value::Array(vec![Value::Object(compaction)]),
                    );
                    object.insert("updatedAt".to_string(), json!(timestamp));
                    bump_turn_revision(object);
                    true
                })
            }
            ProviderEvent::ThreadClosed {
                provider_session_id,
            } => {
                let lifecycle_changed = self
                    .record_sub_agent_lifecycle(agent, &provider_session_id, "shutdown", None)
                    .await;
                self.tool_activity
                    .lock()
                    .await
                    .remove(&key(&provider_session_id));
                self.sub_agents
                    .lock()
                    .await
                    .remove(&key(&provider_session_id));
                let session_changed =
                    self.update_by_provider_id(agent, &provider_session_id, |session| {
                        let timestamp = now_iso();
                        let active_turn_id = session.active_turn_id.take();
                        session.status = "idle".to_string();
                        session.phase = "unknown".to_string();
                        session.completed_at = Some(timestamp.clone());
                        session.error = None;
                        session.summary = Some("Codex thread closed.".to_string());
                        session.last_message = Some("Codex thread closed.".to_string());
                        session.current_tool = None;
                        session.actions = Some(self.session_actions_for(session, None));
                        if let (Some(turn_id), Some(turns)) =
                            (active_turn_id, session.turns.as_mut())
                        {
                            if let Some(turn) = find_turn_mut(turns, &turn_id) {
                                let object = turn.as_object_mut().expect("turn object");
                                object.insert("status".to_string(), json!("completed"));
                                object.insert("phase".to_string(), json!("unknown"));
                                object.insert("completedAt".to_string(), json!(timestamp));
                                object.insert("updatedAt".to_string(), json!(timestamp));
                                bump_turn_revision(object);
                            }
                        }
                        true
                    });
                lifecycle_changed || session_changed
            }
            ProviderEvent::ProviderSessionLifecycle {
                provider_session_id,
                disposition,
            } if disposition == "disconnected" => {
                self.update_by_provider_id(agent, &provider_session_id, |session| {
                    let actions = self.session_actions_for(session, Some(&session.status));
                    if actions.get("send") != Some(&Value::Bool(false)) {
                        return false;
                    }
                    let active = matches!(session.status.as_str(), "running" | "waiting");
                    if active {
                        invalidate_disconnected_provider_session(session);
                    }
                    let changed = session.actions.as_ref() != Some(&actions);
                    session.actions = Some(actions);
                    active || changed
                })
            }
            ProviderEvent::ProviderSessionLifecycle { .. } => false,
            ProviderEvent::UserMessage {
                provider_session_id,
                turn_id,
                item_id,
                text,
                observed_at,
                ..
            } => self.update_by_provider_id(agent, &provider_session_id, |session| {
                let timestamp = observed_at.unwrap_or_else(now_iso);
                session.user_prompt = Some(text.clone());
                let turns = session.turns.get_or_insert_with(Vec::new);
                let turn = ensure_turn(turns, &turn_id, &timestamp);
                let object = turn.as_object_mut().expect("turn object");
                object.insert("userPrompt".to_string(), json!(text));
                let user_messages = object
                    .entry("userMessages")
                    .or_insert_with(|| Value::Array(Vec::new()));
                if let Some(values) = user_messages.as_array_mut() {
                    let exists = values.iter().any(|value| {
                        value.get("id").and_then(Value::as_str) == Some(item_id.as_str())
                    });
                    if !exists {
                        values.push(json!({
                            "id": item_id,
                            "text": text,
                            "attachments": [],
                        }));
                    }
                }
                bump_turn_revision(object);
                true
            }),
            ProviderEvent::AgentMessageDelta {
                provider_session_id: _,
                turn_id: _,
                item_id: _,
                delta: _,
            } => false,
            ProviderEvent::AgentMessageCompleted {
                provider_session_id,
                turn_id,
                item_id,
                text,
                observed_at,
            } => {
                let tool_activity = self
                    .tool_activity
                    .lock()
                    .await
                    .entry(key(&provider_session_id))
                    .or_default()
                    .reset_for_agent_message();
                self.update_by_provider_id(agent, &provider_session_id, |session| {
                    let timestamp = observed_at.unwrap_or_else(now_iso);
                    session.summary = Some(text.clone());
                    session.last_message = Some(text.clone());
                    session.last_message_item_id = Some(item_id.clone());
                    session.tool_calls_since_last_message =
                        tool_activity.tool_calls_since_last_message;
                    session.current_tool = tool_activity.current_tool.clone();
                    session.phase = "responding".to_string();
                    let turns = session.turns.get_or_insert_with(Vec::new);
                    let turn = ensure_turn(turns, &turn_id, &timestamp);
                    let object = turn.as_object_mut().expect("turn object");
                    object.insert("source".to_string(), json!("realtime"));
                    object.insert("summary".to_string(), json!(text));
                    object.insert("lastMessage".to_string(), json!(text));
                    object.insert("lastMessageItemId".to_string(), json!(item_id));
                    object.insert("phase".to_string(), json!("responding"));
                    object.insert("updatedAt".to_string(), json!(timestamp));
                    bump_turn_revision(object);
                    true
                })
            }
            ProviderEvent::GoalUpdated {
                provider_session_id,
                goal,
            } => self.update_by_provider_id(agent, &provider_session_id, |session| {
                if session.goal == goal {
                    return false;
                }
                session.goal = goal.clone();
                true
            }),
            ProviderEvent::TimelineItem { .. } | ProviderEvent::TimelineItemDelta { .. } => false,
            ProviderEvent::SubAgentSnapshot {
                provider_session_id,
                sub_agents,
            } => {
                self.replace_sub_agents(agent, &provider_session_id, &sub_agents)
                    .await
            }
            ProviderEvent::SubAgentActivity {
                provider_session_id,
                updates,
            } => {
                self.apply_sub_agent_updates(agent, &provider_session_id, &updates)
                    .await
            }
            ProviderEvent::ToolActivity {
                provider_session_id,
                turn_id: _,
                item,
                running,
                observed_at: _,
            } => {
                let tool_activity = {
                    let mut trackers = self.tool_activity.lock().await;
                    let tracker = trackers.entry(key(&provider_session_id)).or_default();
                    if running {
                        tracker.started(item.clone())
                    } else {
                        tracker.completed(item.clone())
                    }
                };
                self.update_by_provider_id(agent, &provider_session_id, |session| {
                    session.current_tool = tool_activity.current_tool.clone();
                    session.tool_calls_since_last_message =
                        tool_activity.tool_calls_since_last_message;
                    // ToolActivity is transient presentation state (Node tool-activity).
                    // It cannot synthesize response text, turn revisions or cumulative
                    // counters; those belong to their authoritative message/snapshot.
                    true
                })
            }
            ProviderEvent::ApprovalRequested {
                provider_session_id,
                turn_id,
                summary,
                ..
            } => self.update_by_provider_id(agent, &provider_session_id, |session| {
                if let Some(turn_id) = turn_id.as_deref() {
                    session.active_turn_id = Some(turn_id.to_string());
                }
                session.status = "waiting".to_string();
                session.phase = "approval".to_string();
                session.error = None;
                session.unread = false;
                session.summary = Some(summary.clone());
                session.actions = Some(self.session_actions_for(session, Some("waiting")));
                session.counters.approvals = session.counters.approvals.saturating_add(1);
                if let Some(turn_id) = session.active_turn_id.as_deref() {
                    let timestamp = now_iso();
                    let turns = session.turns.get_or_insert_with(Vec::new);
                    let object = ensure_turn(turns, turn_id, &timestamp)
                        .as_object_mut()
                        .expect("turn object");
                    object.insert("providerTurnId".to_string(), json!(turn_id));
                    object.insert("status".to_string(), json!("waiting"));
                    object.insert("phase".to_string(), json!("approval"));
                    object.insert("summary".to_string(), json!(summary));
                    object.insert("source".to_string(), json!("realtime"));
                    object.insert("updatedAt".to_string(), json!(timestamp));
                    bump_turn_revision(object);
                }
                true
            }),
            ProviderEvent::ApprovalResolved {
                provider_session_id,
                decision,
            } => self.update_by_provider_id(agent, &provider_session_id, |session| {
                let changed = apply_approval_resolution(session, &decision);
                session.actions = Some(self.session_actions_for(session, Some(&session.status)));
                changed
            }),
            ProviderEvent::ConnectionChanged { connected } => {
                if !connected {
                    self.tool_activity
                        .lock()
                        .await
                        .retain(|(owner, _), _| owner != agent);
                    self.sub_agents
                        .lock()
                        .await
                        .retain(|(owner, _), _| owner != agent);
                    self.sub_agent_lifecycles
                        .lock()
                        .await
                        .retain(|(owner, _), _| owner != agent);
                }
                false
            }
        };
        changed
    }

    async fn apply_adapter_snapshot(
        &self,
        agent: &str,
        provider_session_id: &str,
        snapshot: crate::provider_snapshot::ProviderSessionSnapshot,
    ) -> Result<bool, ProviderError> {
        let Some(session) = self.runtime.list().into_iter().find(|session| {
            session.agent == agent
                && session.provider_session_id.as_deref() == Some(provider_session_id)
        }) else {
            return Ok(false);
        };
        let before = session.clone();
        let updated = self.runtime.update(&session.id, |session| {
            crate::provider_snapshot::apply_snapshot(session, snapshot);
            session.actions = Some(self.session_actions_for(session, Some(&session.status)));
            Ok(*session != before)
        })?;
        let session_changed = updated != before;
        let status = match updated.status.as_str() {
            "running" | "waiting" => "running",
            "failed" => "errored",
            _ => "completed",
        };
        let lifecycle_changed = self
            .record_sub_agent_lifecycle(
                agent,
                provider_session_id,
                status,
                updated.error.as_deref(),
            )
            .await;
        Ok(session_changed || lifecycle_changed)
    }

    async fn replace_sub_agents(
        &self,
        agent: &str,
        provider_session_id: &str,
        sub_agents: &[Value],
    ) -> bool {
        let lifecycles = self
            .sub_agent_lifecycles
            .lock()
            .await
            .iter()
            .filter(|((owner, _), _)| owner == agent)
            .map(|(_, value)| value.clone())
            .collect::<Vec<_>>();
        let sub_agents = {
            let mut trackers = self.sub_agents.lock().await;
            let tracker = trackers
                .entry((agent.to_string(), provider_session_id.to_string()))
                .or_default();
            let values = tracker.replace(sub_agents);
            replay_sub_agent_lifecycles(tracker, values, &lifecycles)
        };
        self.update_by_provider_id(agent, provider_session_id, |session| {
            if session.sub_agents == sub_agents {
                return false;
            }
            session.sub_agents = sub_agents;
            true
        })
    }

    async fn apply_sub_agent_updates(
        &self,
        agent: &str,
        provider_session_id: &str,
        updates: &[Value],
    ) -> bool {
        let lifecycles = self
            .sub_agent_lifecycles
            .lock()
            .await
            .iter()
            .filter(|((owner, _), _)| owner == agent)
            .map(|(_, value)| value.clone())
            .collect::<Vec<_>>();
        let sub_agents = {
            let mut trackers = self.sub_agents.lock().await;
            let tracker = trackers
                .entry((agent.to_string(), provider_session_id.to_string()))
                .or_default();
            let values = tracker.apply(updates, &now_iso());
            replay_sub_agent_lifecycles(tracker, values, &lifecycles)
        };
        self.update_by_provider_id(agent, provider_session_id, |session| {
            if session.sub_agents == sub_agents {
                return false;
            }
            session.sub_agents = sub_agents;
            true
        })
    }

    async fn record_sub_agent_lifecycle(
        &self,
        agent: &str,
        provider_session_id: &str,
        status: &str,
        message: Option<&str>,
    ) -> bool {
        let observed_at = now_iso();
        let mut update = json!({
            "threadId": provider_session_id,
            "status": status,
            "observation": "state",
            "observedAt": observed_at,
        });
        if let Some(message) = message.map(str::trim).filter(|value| !value.is_empty()) {
            update["message"] = json!(message);
        }
        self.sub_agent_lifecycles.lock().await.insert(
            (agent.to_string(), provider_session_id.to_string()),
            update.clone(),
        );

        let parent_updates = {
            let mut trackers = self.sub_agents.lock().await;
            trackers
                .iter_mut()
                .filter(|((owner, _), tracker)| {
                    owner == agent && tracker.contains(provider_session_id)
                })
                .map(|((_, parent_session_id), tracker)| {
                    let sub_agents = tracker.apply(&[update.clone()], &observed_at);
                    (parent_session_id.clone(), sub_agents)
                })
                .collect::<Vec<_>>()
        };
        let mut changed = false;
        for (parent_session_id, sub_agents) in parent_updates {
            changed |= self.update_by_provider_id(agent, &parent_session_id, |session| {
                if session.sub_agents == sub_agents {
                    return false;
                }
                session.sub_agents = sub_agents;
                true
            });
        }
        changed
    }

    fn update_by_provider_id<F>(&self, agent: &str, provider_session_id: &str, mutate: F) -> bool
    where
        F: FnOnce(&mut AiSession) -> bool,
    {
        let Some(session) = self.runtime.list().into_iter().find(|session| {
            session.agent == agent
                && session.provider_session_id.as_deref() == Some(provider_session_id)
        }) else {
            return false;
        };
        self.runtime
            .update(&session.id, |session| Ok(mutate(session)))
            .is_ok()
    }

    fn restore_completed_creates(&self) {
        let Some(path) = self.create_store_path.as_deref() else {
            return;
        };
        let Ok(bytes) = std::fs::read(path) else {
            return;
        };
        let Ok(store) = serde_json::from_slice::<Value>(&bytes) else {
            tracing::warn!(path = %path.display(), "ignoring invalid AI session create operation store");
            return;
        };
        let mut completed = self
            .completed_creates
            .try_lock()
            .expect("controller construction");
        for record in store
            .get("completed")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(client_request_id) = record
                .get("clientRequestId")
                .and_then(Value::as_str)
                .map(ToString::to_string)
            else {
                continue;
            };
            let Some(result) = record
                .get("result")
                .cloned()
                .and_then(|value| serde_json::from_value::<AiSessionCreateResult>(value).ok())
            else {
                continue;
            };
            let fingerprint = record
                .get("fingerprint")
                .and_then(Value::as_str)
                .filter(|value| is_create_fingerprint(value))
                .map(ToString::to_string);
            completed.insert(
                client_request_id.clone(),
                CompletedCreateOperation {
                    client_request_id,
                    fingerprint,
                    result,
                },
            );
        }
    }

    async fn persist_completed_creates(&self) {
        let Some(path) = self.create_store_path.as_deref() else {
            return;
        };
        let completed = self.completed_creates.lock().await;
        let store = CreateOperationStore {
            version: 2,
            completed: completed.values().cloned().collect(),
        };
        let Ok(bytes) = serde_json::to_vec_pretty(&store) else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Err(error) =
            controlled_instance_core::atomic::write_atomic(path, &bytes, Some(0o600))
        {
            tracing::warn!(path = %path.display(), %error, "failed to persist AI session create operations");
        }
    }
}

fn replay_sub_agent_lifecycles(
    tracker: &mut CodexSubAgentTracker,
    sub_agents: Vec<Value>,
    lifecycles: &[Value],
) -> Vec<Value> {
    let observed_at = now_iso();
    let updates = sub_agents
        .iter()
        .filter_map(|sub_agent| {
            let thread_id = sub_agent.get("threadId").and_then(Value::as_str)?;
            let lifecycle = lifecycles.iter().find(|lifecycle| {
                lifecycle.get("threadId").and_then(Value::as_str) == Some(thread_id)
            })?;
            let status = lifecycle.get("status").and_then(Value::as_str)?;
            let message = lifecycle.get("message").and_then(Value::as_str);
            let differs = sub_agent.get("status").and_then(Value::as_str) != Some(status)
                || message.is_some() && sub_agent.get("message").and_then(Value::as_str) != message;
            differs.then(|| {
                let mut update = lifecycle.clone();
                update["observedAt"] = json!(observed_at);
                update
            })
        })
        .collect::<Vec<_>>();
    if updates.is_empty() {
        return sub_agents;
    }
    tracker.apply(&updates, &observed_at)
}

fn provider_order(agent: &str) -> usize {
    match agent {
        "codex" => 0,
        "claude" => 1,
        "opencode" => 2,
        _ => 3,
    }
}

#[derive(Debug, Clone)]
pub struct ProviderMessageInput {
    pub message: AiSessionMessageInput,
    pub attachments: Vec<ProviderAttachment>,
    pub message_id: Option<String>,
    /// Sending-time trigger snapshot; never part of the public wire input.
    pub trigger: Option<AiSessionMessageTrigger>,
    /// Internal Control Plane provenance; never part of the public wire input.
    pub sender_control_plane_id: Option<String>,
}

impl ProviderMessageInput {
    pub fn from_wire(message: &AiSessionMessageInput) -> Self {
        Self {
            message: message.clone(),
            attachments: Vec::new(),
            message_id: None,
            trigger: None,
            sender_control_plane_id: None,
        }
    }

    pub fn with_sender(mut self, sender_control_plane_id: Option<&str>) -> Self {
        self.sender_control_plane_id = sender_control_plane_id
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToString::to_string);
        self
    }

    pub fn from_queue_item(item: &Value) -> Result<Self, ProviderError> {
        let message = item
            .get("message")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                ProviderError::new(
                    "AI_SESSION_QUEUE_ITEM_INVALID",
                    "Queued message is invalid.",
                    500,
                )
            })?
            .to_string();
        let attachments: Vec<ProviderAttachment> = item
            .get("attachments")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|attachment| {
                Some(ProviderAttachment {
                    meta: serde_json::from_value(attachment.clone()).ok()?,
                    path: PathBuf::new(),
                    source: ProviderAttachmentSource::Retained,
                    runtime_path: None,
                })
            })
            .collect();
        let references = item
            .get("references")
            .cloned()
            .and_then(|value| serde_json::from_value(value).ok())
            .unwrap_or_default();
        let permission_mode = item
            .get("permissionMode")
            .and_then(Value::as_str)
            .and_then(parse_permission_mode);
        let mentions = item
            .get("mentions")
            .and_then(|value| crate::read_ai_session_mention_spans(&message, value))
            .unwrap_or_default();
        let trigger = crate::read_ai_session_message_trigger(item.get("trigger"));
        Ok(Self {
            message: AiSessionMessageInput {
                message,
                mode: None,
                client_request_id: None,
                attachments: Vec::new(),
                references,
                mentions,
                permission_mode,
            },
            attachments,
            message_id: item
                .get("messageId")
                .and_then(Value::as_str)
                .map(ToString::to_string),
            trigger,
            sender_control_plane_id: item
                .get("senderControlPlaneId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(ToString::to_string),
        })
    }
}

fn provider_message(
    input: &ProviderMessageInput,
    staged: &StagedAiSessionMessageAttachments,
) -> ProviderMessage {
    ProviderMessage {
        message: input.message.message.clone(),
        attachments: staged
            .provider_attachments
            .iter()
            .map(provider_attachment)
            .collect(),
        references: input.message.references.clone(),
        permission_mode: input.message.permission_mode,
        message_id: Some(staged.message_id.clone()),
        user_message_attachments: staged.attachments.clone(),
        story_agent_tools: None,
    }
}

fn apply_provider_dispatch_context(
    provider_input: &mut ProviderMessageInput,
    resource_context: Option<&str>,
) {
    let trigger_context = provider_input
        .trigger
        .as_ref()
        .map(build_trigger_dispatch_context);
    if trigger_context.is_none() && resource_context.is_none() {
        return;
    }
    let message = message_with_provider_contexts(
        &provider_input.message.message,
        trigger_context.as_deref(),
        resource_context,
    );
    provider_input.message.message = message;
}

fn message_with_provider_contexts(
    message: &str,
    trigger_context: Option<&str>,
    resource_context: Option<&str>,
) -> String {
    let message = message.trim_matches(controlled_instance_core::text::is_js_whitespace);
    let mut parts = Vec::new();
    if let Some(context) = trigger_context.filter(|value| !value.is_empty()) {
        parts.push(context);
    }
    if !message.is_empty() {
        parts.push(message);
    }
    if let Some(context) = resource_context.filter(|value| !value.is_empty()) {
        parts.push(context);
    }
    parts.join("\n\n")
}

fn build_trigger_dispatch_context(trigger: &AiSessionMessageTrigger) -> String {
    let mut lines = vec![
        "[Trigger context - application metadata]".to_string(),
        "This message was sent automatically by a TaskHandoff trigger.".to_string(),
        format!("name: {}", normalize_trigger_single_line(&trigger.name)),
    ];
    if let Some(trigger_id) = trigger
        .trigger_id
        .as_deref()
        .map(normalize_trigger_single_line)
        .filter(|value| !value.is_empty())
    {
        lines.push(format!("trigger_id: {trigger_id}"));
    }
    lines.push(format!(
        "source: {}",
        trigger_source_type_name(trigger.source_type)
    ));
    if let Some(event_summary) = trigger.event_summary.as_deref() {
        let normalized = event_summary.replace("\r\n", "\n").replace('\r', "\n");
        let summary = normalized.trim_matches(controlled_instance_core::text::is_js_whitespace);
        if !summary.is_empty() {
            lines.push("event_summary: |".to_string());
            lines.extend(summary.split('\n').map(|line| format!("  {line}")));
        }
    }
    lines.push("[/Trigger context]".to_string());
    lines.join("\n")
}

fn normalize_trigger_single_line(value: &str) -> String {
    let mut normalized = String::with_capacity(value.len());
    let mut pending_space = false;
    for character in value
        .trim_matches(controlled_instance_core::text::is_js_whitespace)
        .chars()
    {
        if character == '\r' || character == '\n' {
            pending_space = true;
        } else {
            if pending_space {
                normalized.push(' ');
                pending_space = false;
            }
            normalized.push(character);
        }
    }
    normalized
}

fn trigger_source_type_name(value: AiSessionMessageTriggerSourceType) -> &'static str {
    match value {
        AiSessionMessageTriggerSourceType::Manual => "manual",
        AiSessionMessageTriggerSourceType::Schedule => "schedule",
        AiSessionMessageTriggerSourceType::FileChange => "file-change",
        AiSessionMessageTriggerSourceType::AiSession => "ai-session",
        AiSessionMessageTriggerSourceType::Script => "script",
    }
}

fn message_input_has_content(input: &AiSessionMessageInput) -> bool {
    message_has_content(&input.message, &input.attachments, &input.references)
}

fn message_has_content(
    message: &str,
    attachments: &[AiSessionAttachmentInput],
    references: &[AiSessionReference],
) -> bool {
    !message.trim().is_empty() || !attachments.is_empty() || !references.is_empty()
}

fn provider_attachment(attachment: &RetainedAiSessionMessageAttachment) -> ProviderAttachment {
    ProviderAttachment {
        meta: attachment.meta.clone(),
        path: attachment.retained_path.clone(),
        source: attachment.source,
        runtime_path: attachment.runtime_path.clone(),
    }
}

fn queued_item(session: &AiSession, queue_id: &str) -> Result<Value, ProviderError> {
    session
        .queue
        .items
        .iter()
        .find(|item| item.get("id").and_then(Value::as_str) == Some(queue_id))
        .cloned()
        .ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_QUEUE_ITEM_NOT_FOUND",
                "Queued message not found.",
                404,
            )
        })
}

fn canonical_directory(value: &str) -> Result<PathBuf, ProviderError> {
    let path = PathBuf::from(value);
    if !path.is_absolute() {
        return Err(ProviderError::new(
            "AI_SESSION_RUNTIME_PATH_INVALID",
            "AI session cwd must be an absolute runtime path.",
            400,
        ));
    }
    let canonical = std::fs::canonicalize(&path).map_err(|_| {
        ProviderError::new(
            "AI_SESSION_RUNTIME_PATH_NOT_FOUND",
            format!("AI session cwd does not exist: {value}"),
            400,
        )
    })?;
    if !canonical.is_dir() {
        return Err(ProviderError::new(
            "AI_SESSION_RUNTIME_PATH_NOT_DIRECTORY",
            format!("AI session cwd is not a directory: {value}"),
            400,
        ));
    }
    Ok(canonical)
}

fn attachment_required_kind(
    attachment: &AiSessionAttachmentInput,
) -> Result<AiSessionAttachmentKind, ProviderError> {
    attachment.kind.ok_or_else(|| {
        ProviderError::new(
            "AI_SESSION_ATTACHMENT_INVALID",
            "Attachment kind is required.",
            400,
        )
    })
}

fn attachment_required_name(
    attachment: &AiSessionAttachmentInput,
) -> Result<String, ProviderError> {
    attachment.name.clone().ok_or_else(|| {
        ProviderError::new(
            "AI_SESSION_ATTACHMENT_INVALID",
            "Attachment name is required.",
            400,
        )
    })
}

fn attachment_required_mime(
    attachment: &AiSessionAttachmentInput,
) -> Result<String, ProviderError> {
    attachment.mime.clone().ok_or_else(|| {
        ProviderError::new(
            "AI_SESSION_ATTACHMENT_INVALID",
            "Attachment MIME type is required.",
            400,
        )
    })
}

fn is_session_busy(session: &AiSession) -> bool {
    matches!(session.status.as_str(), "running" | "waiting")
}

fn has_pending_user_queue(session: &AiSession) -> bool {
    session.queue.paused != Some(true)
        && session
            .queue
            .items
            .iter()
            .any(|item| item.get("status").and_then(Value::as_str) == Some("queued"))
}

fn steer_unsupported(agent: &str) -> ProviderError {
    ProviderError::new(
        "AI_SESSION_STEER_UNSUPPORTED",
        format!("{agent} sessions do not support turn steering."),
        400,
    )
}

fn trigger_queue_forbidden() -> ProviderError {
    ProviderError::conflict(
        "TRIGGER_SESSION_QUEUE_FORBIDDEN",
        "Session trigger dispatch must start or steer a turn and cannot enter the AI session queue.",
    )
}

fn has_active_codex_descendants(session: &AiSession, sessions: &[AiSession]) -> bool {
    let provider_session_id = session.provider_session_id.as_deref();
    session
        .lineage
        .as_ref()
        .and_then(|lineage| lineage.get("kind"))
        .and_then(Value::as_str)
        == Some("subagent")
        || provider_session_id.is_some_and(|provider_session_id| {
            sessions.iter().any(|candidate| {
                candidate
                    .lineage
                    .as_ref()
                    .and_then(|lineage| lineage.get("kind"))
                    .and_then(Value::as_str)
                    == Some("subagent")
                    && candidate
                        .lineage
                        .as_ref()
                        .and_then(|lineage| lineage.get("parentProviderSessionId"))
                        .and_then(Value::as_str)
                        == Some(provider_session_id)
            })
        })
}

pub(crate) fn default_provider_actions(status: Option<&str>) -> Value {
    let active = status.is_some_and(|status| matches!(status, "running" | "waiting"));
    json!({
        "send": true,
        "interrupt": active,
        "approval": status == Some("waiting"),
        "fork": true,
        "rename": true,
        "close": true,
    })
}

fn apply_lifecycle(session: &mut AiSession, status: &str) -> bool {
    match status {
        "idle" => {
            session.status = "idle".to_string();
            session.phase = "unknown".to_string();
            session.active_turn_id = None;
            true
        }
        "running" | "waiting" | "failed" => {
            session.status = status.to_string();
            if status == "failed" {
                session.phase = "unknown".to_string();
            }
            true
        }
        _ => false,
    }
}

// A lifecycle acknowledgement is authoritative at the controller boundary. The
// later provider completion repeats that transition and must preserve the
// committed turn's timestamp, response, source and content revision.
pub fn invalidate_disconnected_provider_session(session: &mut AiSession) -> bool {
    let active = matches!(session.status.as_str(), "running" | "waiting");
    if active {
        let turn_id = session.active_turn_id.clone();
        complete_session_turn(
            session,
            turn_id.as_deref(),
            turn_id.as_deref(),
            "failed",
            &now_iso(),
            None,
            "realtime",
        );
        session.error =
            Some("The ACP Agent disconnected before confirming the prompt outcome.".into());
    }
    let actions = json!({ "send": false, "interrupt": false, "approval": false, "close": true, "openApp": false, "rename": false, "fork": false });
    let changed = session.actions.as_ref() != Some(&actions);
    session.actions = Some(actions);
    active || changed
}

fn complete_session_turn(
    session: &mut AiSession,
    turn_id: Option<&str>,
    provider_turn_id: Option<&str>,
    status: &str,
    completed_at: &str,
    text: Option<&str>,
    source: &str,
) -> bool {
    let previous = (
        session.status.clone(),
        session.phase.clone(),
        session.active_turn_id.clone(),
        session.completed_at.clone(),
        session.summary.clone(),
        session.last_message.clone(),
        session.current_tool.clone(),
        session.unread,
    );
    let was_active = matches!(session.status.as_str(), "running" | "waiting");
    let mut completed_at = completed_at.to_string();
    let mut had_completion = false;
    let mut turn_changed = false;
    if let Some(turn) = turn_id.and_then(|id| {
        session
            .turns
            .as_mut()
            .and_then(|turns| find_turn_mut(turns, id))
    }) {
        let object = turn.as_object_mut().expect("turn object");
        let before = object.clone();
        if let Some(existing) = object.get("completedAt").and_then(Value::as_str) {
            completed_at = existing.to_string();
            had_completion = true;
        }
        object.insert("status".to_string(), json!(status));
        object.insert("phase".to_string(), json!("unknown"));
        object.insert("completedAt".to_string(), json!(completed_at));
        if let Some(text) = text {
            object.insert("summary".to_string(), json!(text));
            object.insert("lastMessage".to_string(), json!(text));
        }
        if let Some(id) = provider_turn_id {
            object.insert("providerTurnId".to_string(), json!(id));
        }
        turn_changed = *object != before;
        if turn_changed {
            object.insert("source".to_string(), json!(source));
            object.insert("updatedAt".to_string(), json!(now_iso()));
            bump_turn_revision(object);
        }
    }
    session.status = if status == "failed" { "failed" } else { "idle" }.to_string();
    session.phase = "unknown".to_string();
    session.active_turn_id = None;
    session.completed_at = Some(completed_at);
    session.current_tool = None;
    if let Some(text) = text {
        session.summary = Some(text.to_string());
        session.last_message = Some(text.to_string());
    } else if !had_completion {
        session.summary = None;
        session.last_message = None;
    }
    if was_active {
        session.unread = true;
    }
    turn_changed
        || previous
            != (
                session.status.clone(),
                session.phase.clone(),
                session.active_turn_id.clone(),
                session.completed_at.clone(),
                session.summary.clone(),
                session.last_message.clone(),
                session.current_tool.clone(),
                session.unread,
            )
}

fn apply_approval_resolution(session: &mut AiSession, decision: &str) -> bool {
    let skip = decision == "skip";
    let status = if skip { "idle" } else { "running" };
    let phase = if skip { "unknown" } else { "thinking" };
    let mut changed = session.status != status || session.phase != phase;
    if skip {
        if matches!(session.status.as_str(), "running" | "waiting") {
            changed |= !session.unread;
            session.unread = true;
        }
        changed |= session.current_tool.is_some();
        session.current_tool = None;
    } else {
        changed |= session.unread || session.error.is_some();
        session.unread = false;
        session.error = None;
    }
    session.status = status.to_string();
    session.phase = phase.to_string();
    if let Some(turn) = session.active_turn_id.as_deref().and_then(|id| {
        session
            .turns
            .as_mut()
            .and_then(|turns| find_turn_mut(turns, id))
    }) {
        let object = turn.as_object_mut().expect("turn object");
        let before = object.clone();
        object.insert(
            "status".to_string(),
            json!(if skip { "completed" } else { "running" }),
        );
        object.insert("phase".to_string(), json!(phase));
        if skip && object.get("completedAt").and_then(Value::as_str).is_none() {
            object.insert("completedAt".to_string(), json!(now_iso()));
        }
        if *object != before {
            object.insert("source".to_string(), json!("control"));
            object.insert("updatedAt".to_string(), json!(now_iso()));
            bump_turn_revision(object);
            changed = true;
        }
    }
    changed
}

fn ensure_turn<'a>(turns: &'a mut Vec<Value>, turn_id: &str, timestamp: &str) -> &'a mut Value {
    ensure_started_turn(turns, turn_id, timestamp, None)
}

fn ensure_started_turn<'a>(
    turns: &'a mut Vec<Value>,
    turn_id: &str,
    timestamp: &str,
    goal: Option<&AiSessionGoal>,
) -> &'a mut Value {
    let index = turns.iter().position(|turn| {
        turn.get("id").and_then(Value::as_str) == Some(turn_id)
            || turn.get("providerTurnId").and_then(Value::as_str) == Some(turn_id)
    });
    let index = match index {
        Some(index) => index,
        None => {
            let mut turn = json!({
                "id": turn_id,
                "providerTurnId": turn_id,
                "source": "realtime",
                "status": "running",
                "phase": "thinking",
                "revision": 0,
                "startedAt": timestamp,
                "updatedAt": timestamp,
            });
            if let Some(goal) = goal {
                turn["goalTriggerObjective"] = json!(goal.objective);
            }
            turns.push(turn);
            turns.len() - 1
        }
    };
    &mut turns[index]
}

fn find_turn_mut<'a>(turns: &'a mut [Value], turn_id: &str) -> Option<&'a mut Value> {
    turns.iter_mut().find(|turn| {
        turn.get("id").and_then(Value::as_str) == Some(turn_id)
            || turn.get("providerTurnId").and_then(Value::as_str) == Some(turn_id)
    })
}

fn bump_turn_revision(turn: &mut Map<String, Value>) {
    let revision = turn.get("revision").and_then(Value::as_u64).unwrap_or(0) + 1;
    turn.insert("revision".to_string(), json!(revision));
}

fn parse_permission_mode(value: &str) -> Option<AiSessionPermissionMode> {
    match value {
        "ask" => Some(AiSessionPermissionMode::Ask),
        "auto-review" => Some(AiSessionPermissionMode::AutoReview),
        "full-access" => Some(AiSessionPermissionMode::FullAccess),
        _ => None,
    }
}

fn create_fingerprint(
    input: &AiSessionCreateInput,
    options: &AiSessionManagedCreateOptions,
) -> Result<String, ProviderError> {
    let mut value = serde_json::to_value(input).map_err(|error| {
        ProviderError::new("AI_SESSION_CONTROL_INVALID", error.to_string(), 400)
    })?;
    if let Some(object) = value.as_object_mut() {
        object.remove("clientRequestId");
        if let Some(message) = object.get_mut("message").and_then(Value::as_object_mut) {
            message.remove("clientRequestId");
        }
        if !options.runtime_workspace_roots.is_empty() {
            object.insert(
                "runtimeWorkspaceRoots".to_string(),
                Value::Array(
                    options
                        .runtime_workspace_roots
                        .iter()
                        .map(|root| Value::String(root.display().to_string()))
                        .collect(),
                ),
            );
        }
        if let Some(tools) = &options.agent_tools {
            object.insert(
                "agentTools".to_string(),
                Value::Array(tools.iter().cloned().map(Value::String).collect()),
            );
        }
        if let Some(appended_prompt) = &options.appended_prompt {
            object.insert(
                "appendedPrompt".to_string(),
                Value::String(appended_prompt.clone()),
            );
        }
    }
    crate::strip_null_object_fields(&mut value);
    Ok(hex::encode(Sha256::digest(canonical_json_bytes(&value))))
}

fn is_create_fingerprint(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn send_fingerprint(
    session_id: &str,
    input: &ProviderMessageInput,
    steer_when_busy: bool,
) -> String {
    let message = &input.message;
    let mut value = json!({
        "sessionId": session_id,
        "message": message.message,
        "mode": message.mode.unwrap_or(AiSessionSendMode::Auto),
        "permissionMode": message.permission_mode,
        "references": message.references,
        "attachments": message
            .attachments
            .iter()
            .map(|attachment| attachment.id.as_str())
            .collect::<Vec<_>>(),
    });
    if !message.mentions.is_empty() {
        value["mentions"] = json!(message.mentions);
    }
    if let Some(trigger) = &input.trigger {
        value["trigger"] = json!([
            trigger.name.as_str(),
            trigger.trigger_id.as_deref(),
            trigger.source_type,
            trigger.event_summary.as_deref(),
        ]);
    }
    if steer_when_busy {
        value["steerWhenBusy"] = json!(true);
    }
    hex::encode(Sha256::digest(canonical_json_bytes(&value)))
}

fn canonical_json_bytes(value: &Value) -> Vec<u8> {
    serde_json::to_vec(&canonical_value(value)).unwrap_or_default()
}

fn canonical_value(value: &Value) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.iter().map(canonical_value).collect()),
        Value::Object(object) => {
            let mut keys = object.keys().collect::<Vec<_>>();
            keys.sort();
            Value::Object(
                keys.into_iter()
                    .map(|key| (key.clone(), canonical_value(&object[key])))
                    .collect(),
            )
        }
        _ => value.clone(),
    }
}

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    mod opencode_interaction_parity {
        include!("opencode_interaction_parity.rs");
    }
    #[cfg(unix)]
    mod codex_interaction_parity {
        include!("codex_interaction_parity.rs");
    }
    #[cfg(unix)]
    mod rollback_parity {
        include!("provider_rollback_parity.rs");
    }
    #[cfg(unix)]
    mod commit_parity {
        include!("provider_commit_parity.rs");
    }
    use controlled_instance_protocol::{
        AiSessionCounters, AiSessionProviderActions, AiSessionProviderTimelineCapabilities,
        AiSessionQueue, AiSessionTimelineItem,
    };

    #[test]
    fn model_selection_sources_have_distinct_stable_identities_and_matching_rules() {
        let entity = AiSessionModelSelection::entity(
            "mdl_1",
            "shared-model",
            Some("shared-upstream".to_string()),
        );
        let builtin = AiSessionModelSelection::builtin("shared-model", "shared-upstream");

        assert_eq!(entity.source(), AiSessionModelSelectionSource::Entity);
        assert_eq!(builtin.source(), AiSessionModelSelectionSource::Builtin);
        assert_eq!(entity.provider_identity(), "entity:mdl_1");
        assert_eq!(builtin.provider_identity(), "builtin:openai");
        assert_eq!(entity.identity(), "entity:mdl_1:shared-upstream");
        assert_eq!(builtin.identity(), "builtin:openai:shared-upstream");
        assert_ne!(entity.provider_identity(), builtin.provider_identity());
        assert_ne!(entity.identity(), builtin.identity());

        assert!(entity.same_provider(&AiSessionModelSelection::entity(
            "mdl_1",
            "renamed-model",
            Some("shared-upstream".to_string()),
        )));
        assert!(!entity.same_provider(&builtin));
        assert!(!entity.same_selection(&builtin));
        assert!(entity.same_selection(&AiSessionModelSelection::entity(
            "mdl_1",
            "shared-upstream",
            None,
        )));
        assert!(!entity.same_selection(&AiSessionModelSelection::entity(
            "mdl_1",
            "shared-model",
            Some("other-upstream".to_string()),
        )));
        assert!(builtin.same_selection(&AiSessionModelSelection::builtin(
            "renamed-model",
            "shared-upstream",
        )));
        assert!(!builtin.same_selection(&AiSessionModelSelection::builtin(
            "renamed-model",
            "other-upstream",
        )));

        assert!(entity.is_allowed_for_agent("opencode"));
        assert!(builtin.is_allowed_for_agent("codex"));
        assert!(!builtin.is_allowed_for_agent("opencode"));
        assert!(!builtin.is_allowed_for_agent("gemini"));
    }

    #[test]
    fn model_selection_decoder_rejects_ambiguous_sources_and_ignores_unknown_fields() {
        let entity: AiSessionModelSelection = serde_json::from_value(json!({
            "modelEntityId": "mdl_1",
            "modelName": " shared-model ",
            "modelUpstreamName": "shared-upstream",
            "futureField": true
        }))
        .expect("entity selection");
        assert_eq!(entity.entity_id(), Some("mdl_1"));
        assert_eq!(entity.display_name(), "shared-model");
        assert_eq!(entity.upstream_name(), "shared-upstream");
        assert!(serde_json::to_value(&entity)
            .expect("entity JSON")
            .get("futureField")
            .is_none());

        let builtin: AiSessionModelSelection = serde_json::from_value(json!({
            "builtinProvider": "openai",
            "modelName": "shared-model",
            "modelUpstreamName": "shared-upstream",
            "futureField": true
        }))
        .expect("builtin selection");
        assert_eq!(
            builtin,
            AiSessionModelSelection::builtin("shared-model", "shared-upstream")
        );
        let serialized = serde_json::to_value(&builtin).expect("builtin JSON");
        assert!(serialized.get("modelEntityId").is_none());
        assert!(serialized.get("futureField").is_none());

        for invalid in [
            json!({
                "modelEntityId": "mdl_1",
                "builtinProvider": "openai",
                "modelName": "shared-model"
            }),
            json!({ "modelName": "shared-model", "modelUpstreamName": "shared-upstream" }),
            json!({ "builtinProvider": "unknown", "modelName": "m", "modelUpstreamName": "u" }),
            json!({ "builtinProvider": "openai", "modelName": "m" }),
            json!({ "builtinProvider": "openai", "modelName": " ", "modelUpstreamName": "u" }),
            json!({
                "modelEntityId": "mdl_1",
                "modelName": "m",
                "modelUpstreamName": 7
            }),
        ] {
            assert!(
                serde_json::from_value::<AiSessionModelSelection>(invalid).is_err(),
                "invalid selection must be rejected"
            );
        }
    }

    fn test_session() -> AiSession {
        AiSession {
            id: "ses_0000000000001".to_string(),
            agent: "codex".to_string(),
            creation_source: "ai-session".to_string(),
            app_session_id: None,
            app_id: None,
            provider_session_id: Some("thread-1".to_string()),
            lineage: None,
            provider_meta: None,
            model_selection: None,
            reasoning_effort: None,
            story_id: None,
            color_tags: None,
            pinned: false,
            app_binding_keys: None,
            actions: None,
            active_turn_id: Some("turn-1".to_string()),
            title: None,
            cwd: Some("/workspace".to_string()),
            cwd_folder_id: None,
            user_prompt: None,
            turns: None,
            status: "running".to_string(),
            phase: "thinking".to_string(),
            summary: None,
            last_message: None,
            last_message_item_id: None,
            last_message_control_plane_id: None,
            current_tool: None,
            tool_calls_since_last_message: 0,
            sub_agents: Vec::new(),
            goal: None,
            transcript_path: None,
            transcript_size: None,
            started_at: "2026-11-02T00:00:00.000Z".to_string(),
            updated_at: "2026-11-02T00:00:00.000Z".to_string(),
            completed_at: None,
            error: None,
            counters: AiSessionCounters::default(),
            queue: AiSessionQueue::default(),
            next_input_suggestion: None,
            next_input_suggestion_error: None,
            unread: false,
        }
    }

    fn test_controller() -> (
        Arc<AiSessionRuntime>,
        Arc<AiSessionController>,
        tempfile::TempDir,
    ) {
        let runtime = Arc::new(AiSessionRuntime::new("test", None));
        runtime.save(test_session()).expect("save session");
        let directory = tempfile::tempdir().expect("temporary directory");
        let attachments = Arc::new(AiSessionConversationAttachmentStore::new(directory.path()));
        let controller = AiSessionController::new(
            runtime.clone(),
            attachments.clone(),
            Arc::new(attachments.draft_streams()),
            None,
        );
        (runtime, controller, directory)
    }

    const TERMINAL_RESOURCE_INSTANCE_ID: &str = "ins_terminal_dispatch";

    fn terminal_resource_session(id: &str, overrides: Value) -> AppSession {
        let mut value = json!({
            "id": id,
            "appId": "terminal-tty",
            "title": format!("Terminal {id}"),
            "kind": "tty",
            "status": "running",
            "createdAt": "2026-12-03T00:00:00.000Z",
            "updatedAt": "2026-12-03T00:00:00.000Z",
            "workspace": { "cwd": format!("/workspace/{id}") },
            "paths": { "sessionDir": "/tmp/session", "logDir": "/tmp/log" }
        });
        if let (Some(object), Some(overrides)) = (value.as_object_mut(), overrides.as_object()) {
            for (key, value) in overrides {
                object.insert(key.clone(), value.clone());
            }
        }
        serde_json::from_value(value).expect("terminal app session")
    }

    fn terminal_resource_reference(id: &str, instance_id: &str) -> AiSessionReference {
        AiSessionReference {
            kind: "terminal".to_string(),
            name: "Build terminal".to_string(),
            path: format!("terminal://{instance_id}/{id}"),
        }
    }

    #[derive(Default)]
    struct TerminalResourceProvider {
        messages: std::sync::Mutex<Vec<ProviderMessage>>,
    }

    #[async_trait]
    impl AiSessionControlProvider for TerminalResourceProvider {
        fn agent(&self) -> &str {
            "codex"
        }

        fn capability(&self) -> AiSessionProviderCapability {
            AiSessionProviderCapability {
                agent: "codex".to_string(),
                actions: AiSessionProviderActions {
                    steer: true,
                    ..AiSessionProviderActions::default()
                },
                permission_modes: Vec::new(),
                timeline: AiSessionProviderTimelineCapabilities::default(),
                model_selection: None,
                reasoning_effort: None,
                hierarchy: None,
                mentions: None,
                subscription: None,
            }
        }

        async fn start_message(
            &self,
            _session: &AiSession,
            input: ProviderMessage,
        ) -> Result<ProviderAction, ProviderError> {
            self.messages
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .push(input);
            Ok(ProviderAction {
                provider_turn_id: Some("turn-terminal-dispatch".to_string()),
                ..ProviderAction::simple("send")
            })
        }

        async fn steer_message(
            &self,
            _session: &AiSession,
            input: ProviderMessage,
        ) -> Result<ProviderAction, ProviderError> {
            self.messages
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .push(input);
            Ok(ProviderAction {
                provider_turn_id: Some("turn-terminal-steer".to_string()),
                ..ProviderAction::simple("steer")
            })
        }
    }

    fn terminal_resource_app_sessions(
        sessions: Vec<AppSession>,
    ) -> Arc<std::sync::Mutex<Vec<AppSession>>> {
        Arc::new(std::sync::Mutex::new(sessions))
    }

    fn set_terminal_resource_app_sessions(
        sessions: &std::sync::Mutex<Vec<AppSession>>,
        value: Vec<AppSession>,
    ) {
        *sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = value;
    }

    fn set_terminal_resource_dispatch_source(
        controller: &AiSessionController,
        sessions: Arc<std::sync::Mutex<Vec<AppSession>>>,
    ) {
        controller.set_terminal_resource_dispatch_source(
            TERMINAL_RESOURCE_INSTANCE_ID.to_string(),
            Arc::new(move || {
                sessions
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .clone()
            }),
        );
    }

    fn set_resource_dispatch_sources(
        controller: &AiSessionController,
        app_sessions: Arc<std::sync::Mutex<Vec<AppSession>>>,
        ai_sessions: Arc<std::sync::Mutex<Vec<AiSession>>>,
    ) {
        controller.set_resource_dispatch_source(
            TERMINAL_RESOURCE_INSTANCE_ID.to_string(),
            Arc::new(move || {
                app_sessions
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .clone()
            }),
            Arc::new(move || {
                ai_sessions
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .clone()
            }),
            Arc::new(Vec::new),
        );
    }

    #[tokio::test]
    async fn subscription_adapter_routes_without_a_session_and_keeps_providers_independent() {
        use crate::{
            AgentSubscriptionAdapter, AgentSubscriptionNotification, AgentSubscriptionState,
            AgentSubscriptionStatus,
        };
        use std::sync::atomic::{AtomicBool, Ordering};

        struct FakeSubscriptionAdapter {
            sender: broadcast::Sender<AgentSubscriptionNotification>,
            disposed: AtomicBool,
        }

        #[async_trait]
        impl AgentSubscriptionAdapter for FakeSubscriptionAdapter {
            async fn read_status(&self) -> Result<AgentSubscriptionStatus, ProviderError> {
                Ok(AgentSubscriptionStatus {
                    state: AgentSubscriptionState::Unverified,
                    ..Default::default()
                })
            }

            fn subscribe(
                &self,
            ) -> Result<broadcast::Receiver<AgentSubscriptionNotification>, ProviderError>
            {
                Ok(self.sender.subscribe())
            }

            async fn dispose(&self) {
                self.disposed.store(true, Ordering::SeqCst);
            }
        }

        struct SubscriptionProvider(Arc<FakeSubscriptionAdapter>);

        #[async_trait]
        impl AiSessionControlProvider for SubscriptionProvider {
            fn agent(&self) -> &str {
                "codex"
            }

            fn capability(&self) -> AiSessionProviderCapability {
                minimal_provider_capability("codex")
            }

            fn subscription_adapter(&self) -> Option<Arc<dyn AgentSubscriptionAdapter>> {
                Some(self.0.clone())
            }
        }

        struct PlainProvider;

        #[async_trait]
        impl AiSessionControlProvider for PlainProvider {
            fn agent(&self) -> &str {
                "gemini"
            }

            fn capability(&self) -> AiSessionProviderCapability {
                minimal_provider_capability("gemini")
            }
        }

        let runtime = Arc::new(AiSessionRuntime::new("subscription-adapter-test", None));
        assert!(runtime.list().is_empty());
        let directory = tempfile::tempdir().expect("temporary directory");
        let attachments = Arc::new(AiSessionConversationAttachmentStore::new(directory.path()));
        let controller = AiSessionController::new(
            runtime,
            attachments.clone(),
            Arc::new(attachments.draft_streams()),
            None,
        );
        let (sender, _) = broadcast::channel(8);
        let adapter = Arc::new(FakeSubscriptionAdapter {
            sender,
            disposed: AtomicBool::new(false),
        });
        controller.register_provider(Arc::new(SubscriptionProvider(adapter.clone())));
        controller.register_provider(Arc::new(PlainProvider));

        let registered = controller
            .subscription_adapter("codex")
            .expect("registered codex adapter");
        assert_eq!(
            registered.read_status().await.unwrap().state,
            AgentSubscriptionState::Unverified
        );

        let mut notifications = registered.subscribe().unwrap();
        adapter
            .sender
            .send(AgentSubscriptionNotification::Status(
                AgentSubscriptionStatus {
                    state: AgentSubscriptionState::Authenticated,
                    ..Default::default()
                },
            ))
            .unwrap();
        assert_eq!(
            notifications.recv().await.unwrap(),
            AgentSubscriptionNotification::Status(AgentSubscriptionStatus {
                state: AgentSubscriptionState::Authenticated,
                ..Default::default()
            })
        );

        assert!(controller.subscription_adapter("gemini").is_none());
        assert!(controller.provider("gemini").is_ok());
        assert_eq!(
            controller
                .require_subscription_adapter("gemini")
                .err()
                .expect("gemini subscription must be unsupported")
                .code,
            "AGENT_SUBSCRIPTION_UNSUPPORTED"
        );
        assert!(controller.subscription_adapter("opencode").is_none());
        assert_eq!(
            controller
                .provider("opencode")
                .err()
                .expect("opencode provider must be unsupported")
                .code,
            "AI_SESSION_CONTROL_UNSUPPORTED"
        );

        controller.dispose_subscription_adapters().await;
        assert!(adapter.disposed.load(Ordering::SeqCst));
    }

    fn minimal_provider_capability(agent: &str) -> AiSessionProviderCapability {
        AiSessionProviderCapability {
            agent: agent.to_string(),
            actions: Default::default(),
            permission_modes: Vec::new(),
            timeline: Default::default(),
            model_selection: None,
            reasoning_effort: None,
            hierarchy: None,
            mentions: None,
            subscription: None,
        }
    }

    #[tokio::test]
    async fn terminal_resource_mentions_dispatch_context_without_rewriting_user_text() {
        let (runtime, controller, _directory) = test_controller();
        let provider = Arc::new(TerminalResourceProvider::default());
        controller.register_provider(provider.clone());
        let app_sessions = terminal_resource_app_sessions(vec![terminal_resource_session(
            "app_terminal_1",
            json!({}),
        )]);
        set_terminal_resource_dispatch_source(&controller, app_sessions);
        let mut session = test_session();
        session.status = "idle".to_string();
        session.phase = "unknown".to_string();
        session.active_turn_id = None;
        runtime.save(session.clone()).expect("save idle session");

        let result = controller
            .send_message(
                &session.id,
                ProviderMessageInput {
                    message_id: None,
                    sender_control_plane_id: None,
                    trigger: None,
                    message: AiSessionMessageInput {
                        message: String::new(),
                        references: vec![terminal_resource_reference(
                            "app_terminal_1",
                            TERMINAL_RESOURCE_INSTANCE_ID,
                        )],
                        ..Default::default()
                    },
                    attachments: Vec::new(),
                },
            )
            .await
            .expect("dispatch terminal reference");

        let messages = provider
            .messages
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert_eq!(messages.len(), 1);
        assert!(messages[0]
            .message
            .starts_with("[Referenced resources - metadata only]"));
        assert!(messages[0]
            .message
            .contains("Terminal: Terminal app_terminal_1"));
        assert!(messages[0].message.contains(
            "- read: thctl app-session terminal ins_terminal_dispatch app_terminal_1 --tail 200"
        ));
        assert!(messages[0].references.is_empty());
        drop(messages);

        assert!(!result
            .session
            .user_prompt
            .as_deref()
            .unwrap_or_default()
            .contains("Referenced resources"));
        assert!(!serde_json::to_string(&result.session.turns)
            .expect("turns")
            .contains("Referenced resources"));
    }

    #[tokio::test]
    async fn terminal_resource_mentions_steer_uses_current_authoritative_state() {
        let (runtime, controller, _directory) = test_controller();
        let provider = Arc::new(TerminalResourceProvider::default());
        controller.register_provider(provider.clone());
        let app_sessions = terminal_resource_app_sessions(vec![terminal_resource_session(
            "app_terminal_1",
            json!({
                "title": "renamed after queueing",
                "workspace": { "cwd": "/workspace/current" }
            }),
        )]);
        set_terminal_resource_dispatch_source(&controller, app_sessions);

        controller
            .send_message(
                "ses_0000000000001",
                ProviderMessageInput {
                    message_id: None,
                    sender_control_plane_id: None,
                    trigger: None,
                    message: AiSessionMessageInput {
                        message: "Inspect this".to_string(),
                        mode: Some(AiSessionSendMode::Steer),
                        references: vec![terminal_resource_reference(
                            "app_terminal_1",
                            TERMINAL_RESOURCE_INSTANCE_ID,
                        )],
                        ..Default::default()
                    },
                    attachments: Vec::new(),
                },
            )
            .await
            .expect("steer terminal reference");

        let messages = provider
            .messages
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert_eq!(messages.len(), 1);
        assert!(messages[0]
            .message
            .starts_with("Inspect this\n\n[Referenced resources"));
        assert!(messages[0]
            .message
            .contains("Terminal: renamed after queueing"));
        assert!(messages[0].message.contains("- cwd: /workspace/current"));
        assert!(messages[0].references.is_empty());
        assert_eq!(
            runtime
                .get("ses_0000000000001")
                .expect("session")
                .user_prompt
                .as_deref(),
            Some("Inspect this")
        );
    }

    #[tokio::test]
    async fn terminal_resource_mentions_queue_failure_retries_with_fresh_resolution() {
        let (runtime, controller, _directory) = test_controller();
        let provider = Arc::new(TerminalResourceProvider::default());
        controller.register_provider(provider.clone());
        let app_sessions = terminal_resource_app_sessions(vec![terminal_resource_session(
            "app_terminal_1",
            json!({}),
        )]);
        set_terminal_resource_dispatch_source(&controller, app_sessions.clone());
        let reference =
            terminal_resource_reference("app_terminal_1", TERMINAL_RESOURCE_INSTANCE_ID);

        let queued = controller
            .send_message(
                "ses_0000000000001",
                ProviderMessageInput {
                    message_id: None,
                    sender_control_plane_id: None,
                    trigger: None,
                    message: AiSessionMessageInput {
                        message: String::new(),
                        mode: Some(AiSessionSendMode::Queue),
                        references: vec![reference.clone()],
                        ..Default::default()
                    },
                    attachments: Vec::new(),
                },
            )
            .await
            .expect("queue terminal reference");
        let queue_id = queued.action.queue_id.expect("queue id");
        assert_eq!(
            queued.session.queue.items[0]["references"],
            json!([reference])
        );

        runtime
            .update("ses_0000000000001", |session| {
                session.status = "idle".to_string();
                session.phase = "unknown".to_string();
                session.active_turn_id = None;
                Ok(true)
            })
            .expect("idle session");
        set_terminal_resource_app_sessions(
            &app_sessions,
            vec![terminal_resource_session(
                "app_terminal_1",
                json!({ "status": "stopped" }),
            )],
        );
        let error = controller
            .send_next_queued_message("ses_0000000000001")
            .await
            .expect_err("stopped terminal must fail");
        assert_eq!(error.code, "AI_SESSION_REFERENCE_UNAVAILABLE");
        let item = runtime
            .get("ses_0000000000001")
            .expect("session")
            .queue
            .items
            .into_iter()
            .find(|item| item["id"] == queue_id.as_str())
            .expect("failed queue item");
        assert_eq!(item["status"], "failed");
        assert!(item["error"]
            .as_str()
            .unwrap_or_default()
            .contains("not available"));

        runtime
            .retry_queue_item("ses_0000000000001", &queue_id)
            .expect("retry queue item");
        set_terminal_resource_app_sessions(
            &app_sessions,
            vec![terminal_resource_session("app_terminal_1", json!({}))],
        );
        let dispatched = controller
            .send_next_queued_message("ses_0000000000001")
            .await
            .expect("dispatch retry")
            .expect("provider acknowledgement");
        assert_eq!(
            dispatched.action.queue_id.as_deref(),
            Some(queue_id.as_str())
        );
        assert!(dispatched.session.queue.items.is_empty());
        assert!(!dispatched
            .session
            .user_prompt
            .as_deref()
            .unwrap_or_default()
            .contains("Referenced resources"));
        assert!(!serde_json::to_string(&dispatched.session.turns)
            .expect("turns")
            .contains("Referenced resources"));
        let messages = provider
            .messages
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert_eq!(messages.len(), 1);
        assert!(messages[0]
            .message
            .contains("Terminal: Terminal app_terminal_1"));
    }

    #[tokio::test]
    async fn terminal_resource_mentions_reject_unavailable_targets_before_provider_dispatch() {
        let (_runtime, controller, _directory) = test_controller();
        let provider = Arc::new(TerminalResourceProvider::default());
        controller.register_provider(provider.clone());
        let app_sessions = terminal_resource_app_sessions(vec![terminal_resource_session(
            "app_terminal_1",
            json!({}),
        )]);
        set_terminal_resource_dispatch_source(&controller, app_sessions.clone());
        let mut session = test_session();
        session.status = "idle".to_string();
        session.phase = "unknown".to_string();
        session.active_turn_id = None;
        _runtime.save(session.clone()).expect("save idle session");

        for (target, reference) in [
            (
                vec![terminal_resource_session("app_terminal_1", json!({}))],
                terminal_resource_reference("app_terminal_1", "ins_other"),
            ),
            (
                vec![terminal_resource_session(
                    "app_terminal_1",
                    json!({ "status": "stopped" }),
                )],
                terminal_resource_reference("app_terminal_1", TERMINAL_RESOURCE_INSTANCE_ID),
            ),
            (
                vec![terminal_resource_session(
                    "app_terminal_1",
                    json!({ "kind": "web" }),
                )],
                terminal_resource_reference("app_terminal_1", TERMINAL_RESOURCE_INSTANCE_ID),
            ),
            (
                Vec::new(),
                terminal_resource_reference("app_terminal_1", TERMINAL_RESOURCE_INSTANCE_ID),
            ),
        ] {
            set_terminal_resource_app_sessions(&app_sessions, target);
            let error = controller
                .send_message(
                    &session.id,
                    ProviderMessageInput::from_wire(&AiSessionMessageInput {
                        message: "Inspect".to_string(),
                        references: vec![reference],
                        ..Default::default()
                    }),
                )
                .await
                .expect_err("unavailable terminal target");
            assert_eq!(error.code, "AI_SESSION_REFERENCE_UNAVAILABLE");
            assert_eq!(error.status_code, 409);
        }
        assert!(provider
            .messages
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .is_empty());
    }

    #[tokio::test]
    async fn resource_mentions_require_a_dispatch_source() {
        let (_runtime, controller, _directory) = test_controller();
        let provider = Arc::new(TerminalResourceProvider::default());
        controller.register_provider(provider);
        let mut session = test_session();
        session.status = "idle".to_string();
        session.phase = "unknown".to_string();
        session.active_turn_id = None;
        _runtime.save(session.clone()).expect("save idle session");

        let error = controller
            .send_message(
                &session.id,
                ProviderMessageInput::from_wire(&AiSessionMessageInput {
                    message: "Inspect".to_string(),
                    references: vec![terminal_resource_reference(
                        "app_terminal_1",
                        TERMINAL_RESOURCE_INSTANCE_ID,
                    )],
                    ..Default::default()
                }),
            )
            .await
            .expect_err("missing terminal authority");
        assert_eq!(error.code, "AI_SESSION_REFERENCE_UNAVAILABLE");

        let error = controller
            .send_message(
                &session.id,
                ProviderMessageInput::from_wire(&AiSessionMessageInput {
                    message: "Inspect".to_string(),
                    references: vec![AiSessionReference {
                        kind: "ai-session".to_string(),
                        name: "Related session".to_string(),
                        path: format!(
                            "session://{TERMINAL_RESOURCE_INSTANCE_ID}/ses_0000000000002"
                        ),
                    }],
                    ..Default::default()
                }),
            )
            .await
            .expect_err("AI Session references need dispatch authority");
        assert_eq!(error.code, "AI_SESSION_REFERENCE_UNAVAILABLE");
        assert_eq!(error.status_code, 409);
    }

    fn ai_resource_session(id: &str) -> AiSession {
        let mut session = test_session();
        session.id = id.to_string();
        session.agent = "claude".to_string();
        session.app_session_id = None;
        session.provider_session_id = Some(format!("provider-{id}"));
        session.active_turn_id = None;
        session.title = Some(format!("Session {id}"));
        session.cwd = Some(format!("/workspace/{id}"));
        session.status = "waiting".to_string();
        session.phase = "approval".to_string();
        session.summary = Some("Waiting for review".to_string());
        session.updated_at = "2026-12-03T04:00:00.000Z".to_string();
        session.turns = Some(vec![
            json!({
                "id": "turn_old",
                "status": "completed",
                "userPrompt": "older history must not be prefetched",
                "summary": "older history must not be prefetched"
            }),
            json!({
                "id": "turn_latest",
                "status": "waiting",
                "userPrompt": "Review the release",
                "summary": "Waiting for approval"
            }),
        ]);
        session
    }

    fn ai_resource_reference(id: &str, instance_id: &str) -> AiSessionReference {
        AiSessionReference {
            kind: "ai-session".to_string(),
            name: "Related session".to_string(),
            path: format!("session://{instance_id}/{id}"),
        }
    }

    #[tokio::test]
    async fn ai_session_resource_mentions_dispatch_bounded_context_without_rewriting_text() {
        let (runtime, controller, _directory) = test_controller();
        let provider = Arc::new(TerminalResourceProvider::default());
        controller.register_provider(provider.clone());
        let target = ai_resource_session("ses_target");
        let ai_sessions = Arc::new(std::sync::Mutex::new(vec![target]));
        set_resource_dispatch_sources(
            &controller,
            terminal_resource_app_sessions(Vec::new()),
            ai_sessions,
        );
        let mut current = test_session();
        current.status = "idle".to_string();
        current.phase = "unknown".to_string();
        current.active_turn_id = None;
        runtime.save(current.clone()).expect("save idle session");

        let result = controller
            .send_message(
                &current.id,
                ProviderMessageInput::from_wire(&AiSessionMessageInput {
                    message: String::new(),
                    references: vec![ai_resource_reference(
                        "ses_target",
                        TERMINAL_RESOURCE_INSTANCE_ID,
                    )],
                    ..Default::default()
                }),
            )
            .await
            .expect("dispatch AI Session reference");

        let messages = provider
            .messages
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert_eq!(messages.len(), 1);
        let message = &messages[0];
        assert!(message
            .message
            .starts_with("[Referenced resources - metadata only]"));
        assert!(message.message.contains("AI Session: Session ses_target"));
        assert!(message.message.contains("- agent: claude"));
        assert!(message.message.contains("- status: waiting"));
        assert!(message.message.contains("- phase: approval"));
        assert!(message.message.contains("- cwd: /workspace/ses_target"));
        assert!(message.message.contains("- summary: Waiting for review"));
        assert!(message.message.contains(
            "- latest turn: turn_latest waiting: prompt: Review the release result: Waiting for approval"
        ));
        assert!(message
            .message
            .contains("- read: thctl ai-session show ins_terminal_dispatch ses_target --json"));
        assert!(message.message.contains(
            "- transcript: thctl ai-session transcript ins_terminal_dispatch ses_target --tail 200"
        ));
        assert!(!message
            .message
            .contains("older history must not be prefetched"));
        assert!(message.references.is_empty());
        assert!(!result
            .session
            .user_prompt
            .as_deref()
            .unwrap_or_default()
            .contains("Referenced resources"));
    }

    #[tokio::test]
    async fn ai_session_resource_mentions_forward_cross_instance_targets_and_reject_unavailable_same_instance_targets(
    ) {
        let (runtime, controller, _directory) = test_controller();
        let provider = Arc::new(TerminalResourceProvider::default());
        controller.register_provider(provider.clone());
        let ai_sessions = Arc::new(std::sync::Mutex::new(vec![ai_resource_session(
            "ses_target",
        )]));
        set_resource_dispatch_sources(
            &controller,
            terminal_resource_app_sessions(Vec::new()),
            ai_sessions.clone(),
        );
        let mut current = test_session();
        current.status = "idle".to_string();
        current.phase = "unknown".to_string();
        current.active_turn_id = None;
        runtime.save(current.clone()).expect("save idle session");

        for reference in [
            ai_resource_reference("ses_missing", TERMINAL_RESOURCE_INSTANCE_ID),
            ai_resource_reference(&current.id, TERMINAL_RESOURCE_INSTANCE_ID),
        ] {
            let error = controller
                .send_message(
                    &current.id,
                    ProviderMessageInput::from_wire(&AiSessionMessageInput {
                        message: "Inspect".to_string(),
                        references: vec![reference],
                        ..Default::default()
                    }),
                )
                .await
                .expect_err("unavailable AI Session target");
            assert_eq!(error.code, "AI_SESSION_REFERENCE_UNAVAILABLE");
            assert_eq!(error.status_code, 409);
        }
        controller
            .send_message(
                &current.id,
                ProviderMessageInput::from_wire(&AiSessionMessageInput {
                    message: "Inspect".to_string(),
                    references: vec![ai_resource_reference("ses_target", "ins_other")],
                    ..Default::default()
                }),
            )
            .await
            .expect("cross-instance AI Session reference");
        let messages = provider
            .messages
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert_eq!(messages.len(), 1);
        assert!(messages[0].message.contains("AI Session: Related session"));
        assert!(messages[0]
            .message
            .contains("- reference: session://ins_other/ses_target"));
        assert!(messages.iter().all(|message| message.references.is_empty()));
    }

    #[tokio::test]
    async fn queued_ai_session_references_fail_retryably_and_resolve_again() {
        let (runtime, controller, _directory) = test_controller();
        let provider = Arc::new(TerminalResourceProvider::default());
        controller.register_provider(provider.clone());
        let target = ai_resource_session("ses_target");
        let ai_sessions = Arc::new(std::sync::Mutex::new(vec![target.clone()]));
        set_resource_dispatch_sources(
            &controller,
            terminal_resource_app_sessions(Vec::new()),
            ai_sessions.clone(),
        );
        let reference = ai_resource_reference("ses_target", TERMINAL_RESOURCE_INSTANCE_ID);

        let queued = controller
            .send_message(
                "ses_0000000000001",
                ProviderMessageInput::from_wire(&AiSessionMessageInput {
                    message: String::new(),
                    mode: Some(AiSessionSendMode::Queue),
                    references: vec![reference.clone()],
                    ..Default::default()
                }),
            )
            .await
            .expect("queue AI Session reference");
        let queue_id = queued.action.queue_id.expect("queue id");
        assert_eq!(
            queued.session.queue.items[0]["references"],
            json!([reference])
        );

        runtime
            .update("ses_0000000000001", |session| {
                session.status = "idle".to_string();
                session.phase = "unknown".to_string();
                session.active_turn_id = None;
                Ok(true)
            })
            .expect("idle session");
        ai_sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clear();
        let error = controller
            .send_next_queued_message("ses_0000000000001")
            .await
            .expect_err("missing AI Session must fail");
        assert_eq!(error.code, "AI_SESSION_REFERENCE_UNAVAILABLE");
        let item = runtime
            .get("ses_0000000000001")
            .expect("session")
            .queue
            .items
            .into_iter()
            .find(|item| item["id"] == queue_id.as_str())
            .expect("failed queue item");
        assert_eq!(item["status"], "failed");
        assert!(item["error"]
            .as_str()
            .unwrap_or_default()
            .contains("not available"));

        runtime
            .retry_queue_item("ses_0000000000001", &queue_id)
            .expect("retry queue item");
        ai_sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(target);
        let dispatched = controller
            .send_next_queued_message("ses_0000000000001")
            .await
            .expect("dispatch retry")
            .expect("provider acknowledgement");
        assert_eq!(
            dispatched.action.queue_id.as_deref(),
            Some(queue_id.as_str())
        );
        assert!(dispatched.session.queue.items.is_empty());
        let messages = provider
            .messages
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert_eq!(messages.len(), 1);
        assert!(messages[0]
            .message
            .contains("AI Session: Session ses_target"));
    }

    #[tokio::test]
    async fn paused_ai_session_references_survive_restart_and_resolve_on_resume() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let sessions_dir = directory.path().join("sessions");
        let runtime = Arc::new(AiSessionRuntime::new("test", Some(sessions_dir.clone())));
        let mut current = test_session();
        current.status = "running".to_string();
        current.phase = "thinking".to_string();
        runtime.save(current.clone()).expect("save current session");
        let target = ai_resource_session("ses_0000000000002");
        runtime.save(target.clone()).expect("save target session");

        let attachments = Arc::new(AiSessionConversationAttachmentStore::new(directory.path()));
        let controller = AiSessionController::new(
            runtime.clone(),
            attachments.clone(),
            Arc::new(attachments.draft_streams()),
            None,
        );
        let provider = Arc::new(TerminalResourceProvider::default());
        controller.register_provider(provider.clone());
        let ai_sessions = Arc::new(std::sync::Mutex::new(vec![target.clone()]));
        set_resource_dispatch_sources(
            &controller,
            terminal_resource_app_sessions(Vec::new()),
            ai_sessions,
        );
        runtime
            .set_queue_paused(&current.id, true)
            .expect("pause queue");
        let reference = ai_resource_reference("ses_0000000000002", TERMINAL_RESOURCE_INSTANCE_ID);
        let queued = controller
            .send_message(
                &current.id,
                ProviderMessageInput::from_wire(&AiSessionMessageInput {
                    message: "Inspect after restart".to_string(),
                    mode: Some(AiSessionSendMode::Queue),
                    references: vec![reference.clone()],
                    ..Default::default()
                }),
            )
            .await
            .expect("queue paused AI Session reference");
        let queue_id = queued.action.queue_id.expect("queue id");
        assert_eq!(
            queued.session.queue.items[0]["references"],
            json!([reference])
        );
        assert_eq!(queued.session.queue.paused, Some(true));
        assert!(controller
            .send_next_queued_message(&current.id)
            .await
            .expect("paused queue")
            .is_none());

        drop(controller);
        drop(attachments);
        drop(runtime);

        let runtime = Arc::new(AiSessionRuntime::new("test", Some(sessions_dir)));
        let restored = runtime.get(&current.id).expect("reloaded current session");
        assert_eq!(restored.queue.paused, Some(true));
        assert_eq!(restored.queue.items[0]["references"], json!([reference]));
        let reloaded_target = runtime
            .get("ses_0000000000002")
            .expect("reloaded target session");
        let attachments = Arc::new(AiSessionConversationAttachmentStore::new(directory.path()));
        let controller = AiSessionController::new(
            runtime.clone(),
            attachments.clone(),
            Arc::new(attachments.draft_streams()),
            None,
        );
        let provider = Arc::new(TerminalResourceProvider::default());
        controller.register_provider(provider.clone());
        set_resource_dispatch_sources(
            &controller,
            terminal_resource_app_sessions(Vec::new()),
            Arc::new(std::sync::Mutex::new(vec![reloaded_target])),
        );
        runtime
            .update(&current.id, |session| {
                session.status = "idle".to_string();
                session.phase = "unknown".to_string();
                session.active_turn_id = None;
                Ok(true)
            })
            .expect("idle session");
        runtime
            .set_queue_paused(&current.id, false)
            .expect("resume queue");

        let dispatched = controller
            .send_next_queued_message(&current.id)
            .await
            .expect("dispatch after restart")
            .expect("provider acknowledgement");
        assert_eq!(
            dispatched.action.queue_id.as_deref(),
            Some(queue_id.as_str())
        );
        assert!(dispatched.session.queue.items.is_empty());
        let messages = provider
            .messages
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert_eq!(messages.len(), 1);
        assert!(messages[0]
            .message
            .contains("AI Session: Session ses_0000000000002"));
        assert!(messages[0].references.is_empty());
        assert!(!dispatched
            .session
            .user_prompt
            .as_deref()
            .unwrap_or_default()
            .contains("Referenced resources"));
    }

    #[test]
    fn restarted_queue_reclaims_upload_drafts_before_they_can_be_cancelled() {
        for explicit_message_id in [true, false] {
            let directory = tempfile::tempdir().expect("temporary directory");
            let sessions_dir = directory.path().join("sessions");
            let runtime = Arc::new(AiSessionRuntime::new("test", Some(sessions_dir.clone())));
            let session = test_session();
            runtime.save(session.clone()).expect("save session");
            let attachments = AiSessionConversationAttachmentStore::new(directory.path());
            let draft = attachments
                .create_draft(crate::AiSessionAttachmentDraftInput {
                    id: None,
                    scope_type: AiSessionAttachmentScopeType::Session,
                    scope_id: session.id.clone(),
                    kind: AiSessionAttachmentKind::File,
                    name: "restart.txt".to_string(),
                    mime: "text/plain".to_string(),
                    size: 7,
                    content: b"restart".to_vec(),
                })
                .expect("upload draft");
            let staged = attachments
                .stage_message(StageMessageAttachmentsInput {
                    session_id: session.id.clone(),
                    message_id: "msg_restart".to_string(),
                    attachments: Vec::new(),
                    retained_attachment_ids: Vec::new(),
                    runtime_path_root: None,
                    draft_scope_type: Some(AiSessionAttachmentScopeType::Session),
                    draft_scope_id: Some(session.id.clone()),
                    draft_attachment_ids: vec![draft.id.clone()],
                })
                .expect("stage queue attachment");
            runtime
                .enqueue_message(
                    &session.id,
                    "Dispatch after restart",
                    attachments
                        .message_attachment_metas(&session.id, &staged.message_id)
                        .into_iter()
                        .map(|meta| serde_json::to_value(meta).expect("metadata"))
                        .collect(),
                    Vec::new(),
                    None,
                    explicit_message_id.then_some(staged.message_id.as_str()),
                )
                .expect("persist queue");
            drop(runtime);
            drop(attachments);

            let runtime = Arc::new(AiSessionRuntime::new("test", Some(sessions_dir)));
            let attachments = Arc::new(AiSessionConversationAttachmentStore::new(directory.path()));
            let _controller = AiSessionController::new(
                runtime.clone(),
                attachments.clone(),
                Arc::new(attachments.draft_streams()),
                None,
            );
            assert_eq!(
                runtime
                    .queue(&session.id)
                    .expect("restored queue")
                    .items
                    .len(),
                1
            );
            assert!(
                !attachments
                    .cancel_draft(
                        AiSessionAttachmentScopeType::Session,
                        &session.id,
                        &draft.id
                    )
                    .expect("cancel attempt"),
                "queue owns the restored upload; explicit message ID: {explicit_message_id}"
            );
            assert!(!directory
                .path()
                .join("ai-session-attachments/drafts")
                .join(format!("{}.json", draft.id))
                .exists());
            let persisted: Value = serde_json::from_slice(
                &std::fs::read(
                    directory
                        .path()
                        .join("ai-session-attachments/manifests")
                        .join(format!("{}.json", draft.id)),
                )
                .expect("persisted manifest"),
            )
            .expect("manifest JSON");
            assert_eq!(persisted["state"], "staged");
            let content = attachments
                .content(&session.id, &staged.message_id, &draft.id)
                .expect("queued content remains staged");
            assert_eq!(
                std::fs::read(content.path).expect("read content"),
                b"restart"
            );
            assert_eq!(
                attachments
                    .rollback_message(&session.id, &staged.message_id)
                    .expect("rollback"),
                1
            );
            assert!(attachments
                .cancel_draft(
                    AiSessionAttachmentScopeType::Session,
                    &session.id,
                    &draft.id
                )
                .expect("cancel restored draft"));
        }
    }

    #[derive(Default)]
    struct MaterializationProvider {
        create_calls: std::sync::atomic::AtomicUsize,
        start_calls: std::sync::atomic::AtomicUsize,
        delete_calls: std::sync::atomic::AtomicUsize,
        start_delay: std::time::Duration,
        start_error: bool,
        start_turn_id: Option<String>,
        messages: std::sync::Mutex<Vec<String>>,
    }

    #[async_trait]
    impl AiSessionControlProvider for MaterializationProvider {
        fn agent(&self) -> &str {
            "codex"
        }

        fn capability(&self) -> AiSessionProviderCapability {
            AiSessionProviderCapability {
                agent: "codex".to_string(),
                actions: AiSessionProviderActions::default(),
                permission_modes: Vec::new(),
                timeline: AiSessionProviderTimelineCapabilities::default(),
                model_selection: None,
                reasoning_effort: Some(
                    controlled_instance_protocol::AiSessionReasoningEffortCapabilities {
                        select_at_create: true,
                        update_during_session: false,
                    },
                ),
                hierarchy: None,
                mentions: None,
                subscription: None,
            }
        }

        async fn create_session(
            &self,
            input: ProviderCreateInput,
        ) -> Result<ProviderCreateResult, ProviderError> {
            self.create_calls
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Ok(ProviderCreateResult {
                provider_session_id: "thread-reused".to_string(),
                cwd: input.cwd,
                model_selection: input.model_selection,
                reasoning_effort: input.reasoning_effort,
            })
        }

        async fn start_message(
            &self,
            _session: &AiSession,
            input: ProviderMessage,
        ) -> Result<ProviderAction, ProviderError> {
            self.messages
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .push(input.message);
            self.start_calls
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            if !self.start_delay.is_zero() {
                tokio::time::sleep(self.start_delay).await;
            }
            if self.start_error {
                return Err(ProviderError::new(
                    "UPSTREAM_FAILED",
                    "provider start failed",
                    500,
                ));
            }
            Ok(ProviderAction {
                provider_turn_id: self.start_turn_id.clone(),
                ..ProviderAction::simple("send")
            })
        }

        async fn delete_session(&self, _provider_session_id: &str) -> Result<(), ProviderError> {
            self.delete_calls
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Ok(())
        }
    }

    #[tokio::test]
    async fn queue_drain_continues_when_completion_precedes_send_ack() {
        struct FastProvider(std::sync::Weak<AiSessionController>);

        #[async_trait]
        impl AiSessionControlProvider for FastProvider {
            fn agent(&self) -> &str {
                "codex"
            }

            fn capability(&self) -> AiSessionProviderCapability {
                MaterializationProvider::default().capability()
            }

            async fn start_message(
                &self,
                _session: &AiSession,
                input: ProviderMessage,
            ) -> Result<ProviderAction, ProviderError> {
                let turn_id = format!("turn_{}", input.message);
                if input.message == "first" {
                    let controller = self.0.upgrade().unwrap();
                    for event in [
                        ProviderEvent::TurnStarted {
                            provider_session_id: "thread-1".into(),
                            turn_id: turn_id.clone(),
                            started_at: None,
                        },
                        ProviderEvent::TurnCompleted {
                            provider_session_id: "thread-1".into(),
                            turn_id: Some(turn_id.clone()),
                            status: Some("completed".into()),
                            error: None,
                            completed_at: None,
                        },
                    ] {
                        controller.apply_scoped_provider_event("codex", event).await;
                    }
                }
                Ok(ProviderAction {
                    provider_turn_id: Some(turn_id),
                    ..ProviderAction::simple("send")
                })
            }
        }

        let (runtime, controller, _directory) = test_controller();
        controller.register_provider(Arc::new(FastProvider(Arc::downgrade(&controller))));
        let session_id = test_session().id;
        for message in ["first", "second", "third"] {
            controller
                .send_message(
                    &session_id,
                    ProviderMessageInput::from_wire(&AiSessionMessageInput {
                        message: message.into(),
                        ..Default::default()
                    }),
                )
                .await
                .expect("queue while running");
        }
        controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::TurnCompleted {
                    provider_session_id: "thread-1".into(),
                    turn_id: Some("turn-1".into()),
                    status: Some("completed".into()),
                    error: None,
                    completed_at: None,
                },
            )
            .await;
        controller.drain_queue(&session_id).await;
        let session = runtime.get(&session_id).unwrap();
        assert_eq!(session.status, "running");
        assert_eq!(session.active_turn_id.as_deref(), Some("turn_second"));
        assert_eq!(session.queue.items.len(), 1);
        assert_eq!(session.queue.items[0]["message"], "third");
    }

    #[tokio::test]
    async fn queued_mentions_keep_the_accepted_message_id_across_restart() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let sessions_dir = directory.path().join("sessions");
        let runtime = Arc::new(AiSessionRuntime::new("test", Some(sessions_dir.clone())));
        let attachments = Arc::new(AiSessionConversationAttachmentStore::new(directory.path()));
        let controller = AiSessionController::new(
            runtime.clone(),
            attachments.clone(),
            Arc::new(attachments.draft_streams()),
            None,
        );
        let mut session = test_session();
        session.cwd = Some(directory.path().display().to_string());
        std::fs::create_dir_all(directory.path().join("work/docs")).expect("reference target");
        runtime.save(session.clone()).expect("save busy session");
        let provider = Arc::new(MaterializationProvider {
            start_turn_id: Some("dispatched-turn".to_string()),
            ..Default::default()
        });
        controller.register_provider(provider.clone());

        let message = "\u{1f600} @docs @docs";
        let reference = AiSessionReference {
            kind: "directory".to_string(),
            name: "docs".to_string(),
            path: "work/docs".to_string(),
        };
        let mentions = vec![crate::AiSessionMentionSpan {
            start: 9,
            end: 14,
            reference: reference.clone(),
        }];
        let queued = controller
            .send_message(
                &session.id,
                ProviderMessageInput {
                    message_id: None,
                    trigger: None,
                    message: AiSessionMessageInput {
                        message: message.to_string(),
                        references: vec![reference],
                        mentions: mentions.clone(),
                        ..Default::default()
                    },
                    attachments: Vec::new(),
                    sender_control_plane_id: None,
                },
            )
            .await
            .expect("queue while busy");
        assert_eq!(queued.action.action, "queue");
        let queued_item = &queued.session.queue.items[0];
        assert_eq!(queued_item["mentions"], json!(mentions));
        let message_id = queued_item["messageId"]
            .as_str()
            .expect("queued message ID");
        runtime
            .update(&session.id, |session| {
                session.status = "idle".to_string();
                session.phase = "unknown".to_string();
                session.active_turn_id = None;
                Ok(true)
            })
            .expect("return to idle");
        let dispatched = controller
            .send_next_queued_message(&session.id)
            .await
            .expect("dispatch queued message")
            .expect("provider acknowledgement");
        assert_eq!(dispatched.action.queue_id, queued.action.queue_id);
        assert_eq!(
            provider
                .start_calls
                .load(std::sync::atomic::Ordering::Relaxed),
            1
        );
        assert!(dispatched.session.queue.items.is_empty());
        drop(controller);
        drop(runtime);

        let reloaded = AiSessionRuntime::new("test", Some(sessions_dir));
        let session = reloaded.get(&session.id).expect("reloaded session");
        assert!(session.queue.items.is_empty());
        let turns = session.turns.expect("retained turns");
        let turn = turns
            .iter()
            .find(|turn| turn["id"] == "dispatched-turn")
            .expect("provider turn");
        assert_eq!(
            turn["userMessages"],
            json!([{ "id": message_id, "text": message, "attachments": [], "mentions": mentions }])
        );
    }

    #[test]
    fn send_fingerprint_includes_the_trigger_snapshot() {
        let mut input = ProviderMessageInput::from_wire(&AiSessionMessageInput {
            message: "Review the diff".to_string(),
            ..Default::default()
        });
        let plain = send_fingerprint("ses_0000000000001", &input, false);
        input.trigger = Some(AiSessionMessageTrigger {
            name: "Nightly review".to_string(),
            trigger_id: Some("stg_0000000000001".to_string()),
            source_type: controlled_instance_protocol::AiSessionMessageTriggerSourceType::Schedule,
            event_summary: Some("Interval 60000ms".to_string()),
        });
        let triggered = send_fingerprint("ses_0000000000001", &input, false);
        assert_ne!(plain, triggered);
        assert_eq!(
            triggered,
            send_fingerprint("ses_0000000000001", &input, false)
        );
        input.trigger = Some(AiSessionMessageTrigger {
            name: "Nightly review".to_string(),
            trigger_id: Some("stg_0000000000001".to_string()),
            source_type: controlled_instance_protocol::AiSessionMessageTriggerSourceType::Schedule,
            event_summary: Some("Interval 120000ms".to_string()),
        });
        assert_ne!(
            triggered,
            send_fingerprint("ses_0000000000001", &input, false)
        );
    }

    #[tokio::test]
    async fn trigger_snapshots_reach_provider_context_without_entering_user_text() {
        let (runtime, controller, _directory) = test_controller();
        let mut session = test_session();
        session.status = "idle".to_string();
        session.phase = "unknown".to_string();
        session.active_turn_id = None;
        runtime.save(session.clone()).expect("save idle session");
        let provider = Arc::new(MaterializationProvider {
            start_turn_id: Some("turn-trigger".to_string()),
            ..Default::default()
        });
        controller.register_provider(provider.clone());
        let trigger = AiSessionMessageTrigger {
            name: "Nightly review".to_string(),
            trigger_id: Some("stg_0000000000001".to_string()),
            source_type: controlled_instance_protocol::AiSessionMessageTriggerSourceType::Schedule,
            event_summary: Some("Interval 60000ms".to_string()),
        };
        let input = ProviderMessageInput {
            message_id: None,
            trigger: Some(trigger.clone()),
            message: AiSessionMessageInput {
                message: "Review the diff".to_string(),
                client_request_id: Some("trigger-request".to_string()),
                ..Default::default()
            },
            attachments: Vec::new(),
            sender_control_plane_id: None,
        };

        let result = controller
            .send_message(&session.id, input.clone())
            .await
            .expect("send triggered message");
        let turns = result.session.turns.as_deref().expect("turns");
        let turn = turns
            .iter()
            .find(|turn| turn["id"] == "turn-trigger")
            .expect("provider turn");
        assert_eq!(
            turn["userMessages"][0]["trigger"],
            serde_json::to_value(&trigger).expect("trigger json")
        );
        assert_eq!(turn["userMessages"][0]["text"], "Review the diff");
        let messages = provider
            .messages
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert_eq!(messages.len(), 1);
        assert_eq!(
            messages[0],
            format!(
                "{}\n\nReview the diff",
                build_trigger_dispatch_context(&trigger)
            )
        );
        drop(messages);

        let replay = controller
            .send_message(&session.id, input)
            .await
            .expect("replay triggered send");
        assert_eq!(replay.action.action, result.action.action);

        let mut conflicting = ProviderMessageInput::from_wire(&AiSessionMessageInput {
            message: "Review the diff".to_string(),
            client_request_id: Some("trigger-request".to_string()),
            ..Default::default()
        });
        conflicting.trigger = Some(AiSessionMessageTrigger {
            name: "Nightly review".to_string(),
            trigger_id: Some("stg_0000000000001".to_string()),
            source_type: controlled_instance_protocol::AiSessionMessageTriggerSourceType::Schedule,
            event_summary: Some("Interval 120000ms".to_string()),
        });
        let error = controller
            .send_message(&session.id, conflicting)
            .await
            .expect_err("trigger snapshot participates in idempotency");
        assert_eq!(error.code, "AI_SESSION_SEND_REQUEST_CONFLICT");
    }

    #[tokio::test]
    async fn queued_trigger_snapshot_survives_restart_and_acknowledgement() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let sessions_dir = directory.path().join("sessions");
        let runtime = Arc::new(AiSessionRuntime::new("test", Some(sessions_dir.clone())));
        let attachments = Arc::new(AiSessionConversationAttachmentStore::new(directory.path()));
        let controller = AiSessionController::new(
            runtime.clone(),
            attachments.clone(),
            Arc::new(attachments.draft_streams()),
            None,
        );
        let session = test_session();
        runtime.save(session.clone()).expect("save busy session");
        controller.register_provider(Arc::new(MaterializationProvider {
            start_turn_id: Some("turn-queued-trigger".to_string()),
            ..Default::default()
        }));
        let trigger = AiSessionMessageTrigger {
            name: "Nightly review".to_string(),
            trigger_id: Some("stg_0000000000002".to_string()),
            source_type:
                controlled_instance_protocol::AiSessionMessageTriggerSourceType::FileChange,
            event_summary: Some("Changed files:\nsrc/main.rs".to_string()),
        };
        let queued = controller
            .send_message(
                &session.id,
                ProviderMessageInput {
                    message_id: None,
                    trigger: Some(trigger.clone()),
                    message: AiSessionMessageInput {
                        message: "Inspect the change".to_string(),
                        ..Default::default()
                    },
                    attachments: Vec::new(),
                    sender_control_plane_id: None,
                },
            )
            .await
            .expect("queue while busy");
        assert_eq!(queued.action.action, "queue");
        let trigger_json = serde_json::to_value(&trigger).expect("trigger json");
        assert_eq!(queued.session.queue.items[0]["trigger"], trigger_json);
        drop(controller);
        drop(runtime);

        let runtime = Arc::new(AiSessionRuntime::new("test", Some(sessions_dir)));
        let restored = runtime.get(&session.id).expect("restored session");
        assert_eq!(restored.queue.items[0]["trigger"], trigger_json);
        let attachments = Arc::new(AiSessionConversationAttachmentStore::new(directory.path()));
        let controller = AiSessionController::new(
            runtime.clone(),
            attachments.clone(),
            Arc::new(attachments.draft_streams()),
            None,
        );
        let provider = Arc::new(MaterializationProvider {
            start_turn_id: Some("turn-queued-trigger".to_string()),
            ..Default::default()
        });
        controller.register_provider(provider.clone());
        runtime
            .update(&session.id, |session| {
                session.status = "idle".to_string();
                session.phase = "unknown".to_string();
                session.active_turn_id = None;
                Ok(true)
            })
            .expect("return to idle");
        let dispatched = controller
            .send_next_queued_message(&session.id)
            .await
            .expect("dispatch queued message")
            .expect("provider acknowledgement");
        assert!(dispatched.session.queue.items.is_empty());
        let turns = dispatched.session.turns.as_deref().expect("turns");
        let turn = turns
            .iter()
            .find(|turn| turn["id"] == "turn-queued-trigger")
            .expect("provider turn");
        assert_eq!(turn["userMessages"][0]["trigger"], trigger_json);
        assert_eq!(turn["userMessages"][0]["text"], "Inspect the change");
        let messages = provider
            .messages
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assert_eq!(messages.len(), 1);
        assert_eq!(
            messages[0],
            format!(
                "{}\n\nInspect the change",
                build_trigger_dispatch_context(&trigger)
            )
        );
        drop(messages);
        drop(controller);
        drop(runtime);

        let reloaded = AiSessionRuntime::new("test", Some(directory.path().join("sessions")));
        let persisted = reloaded.get(&session.id).expect("persisted session");
        assert!(persisted.queue.items.is_empty());
        assert_eq!(
            persisted
                .turns
                .as_deref()
                .expect("turns")
                .iter()
                .filter_map(|turn| turn.get("userMessages").and_then(Value::as_array))
                .flatten()
                .last()
                .expect("persisted user message")["trigger"],
            trigger_json
        );
    }

    #[test]
    fn trigger_context_matches_the_provider_prompt_contract_and_composes_with_resources() {
        let trigger = AiSessionMessageTrigger {
            name: "Nightly\nreview".to_string(),
            trigger_id: Some("stg_0000000000001".to_string()),
            source_type:
                controlled_instance_protocol::AiSessionMessageTriggerSourceType::FileChange,
            event_summary: Some("Changed files:\r\n\r\nsrc/main.rs".to_string()),
        };
        let trigger_context = build_trigger_dispatch_context(&trigger);
        assert_eq!(
            trigger_context,
            "[Trigger context - application metadata]\nThis message was sent automatically by a TaskHandoff trigger.\nname: Nightly review\ntrigger_id: stg_0000000000001\nsource: file-change\nevent_summary: |\n  Changed files:\n  \n  src/main.rs\n[/Trigger context]"
        );
        assert_eq!(
            message_with_provider_contexts(
                "Inspect this",
                Some(&trigger_context),
                Some("[Referenced resources - metadata only]\nTerminal\n[/Referenced resources]"),
            ),
            format!(
                "{trigger_context}\n\nInspect this\n\n[Referenced resources - metadata only]\nTerminal\n[/Referenced resources]"
            )
        );
        assert_eq!(
            message_with_provider_contexts("Inspect this", None, Some("[resources]")),
            "Inspect this\n\n[resources]"
        );
    }

    #[tokio::test]
    async fn accepted_messages_record_the_control_plane_sender() {
        let (runtime, controller, _directory) = test_controller();
        let mut session = test_session();
        session.status = "idle".to_string();
        session.phase = "unknown".to_string();
        session.active_turn_id = None;
        runtime.save(session.clone()).expect("save idle session");
        controller.register_provider(Arc::new(MaterializationProvider {
            start_turn_id: Some("turn-accepted".to_string()),
            ..Default::default()
        }));

        let result = controller
            .send_message(
                &session.id,
                ProviderMessageInput {
                    message_id: None,
                    trigger: None,
                    message: AiSessionMessageInput {
                        message: "accepted".to_string(),
                        ..Default::default()
                    },
                    attachments: Vec::new(),
                    sender_control_plane_id: Some("cpl_accepted".to_string()),
                },
            )
            .await
            .expect("accepted send");

        assert_eq!(
            result.session.last_message_control_plane_id.as_deref(),
            Some("cpl_accepted")
        );
        assert_eq!(
            runtime
                .get(&session.id)
                .and_then(|session| session.last_message_control_plane_id)
                .as_deref(),
            Some("cpl_accepted")
        );
    }

    #[tokio::test]
    async fn rejected_messages_keep_the_previous_control_plane_sender() {
        let (runtime, controller, _directory) = test_controller();
        let mut session = test_session();
        session.status = "idle".to_string();
        session.phase = "unknown".to_string();
        session.active_turn_id = None;
        session.last_message_control_plane_id = Some("cpl_previous".to_string());
        runtime.save(session.clone()).expect("save idle session");
        controller.register_provider(Arc::new(MaterializationProvider {
            start_error: true,
            ..Default::default()
        }));

        controller
            .send_message(
                &session.id,
                ProviderMessageInput {
                    message_id: None,
                    trigger: None,
                    message: AiSessionMessageInput {
                        message: "rejected".to_string(),
                        ..Default::default()
                    },
                    attachments: Vec::new(),
                    sender_control_plane_id: Some("cpl_rejected".to_string()),
                },
            )
            .await
            .expect_err("provider rejection");

        assert_eq!(
            runtime
                .get(&session.id)
                .and_then(|session| session.last_message_control_plane_id)
                .as_deref(),
            Some("cpl_previous")
        );
    }

    #[tokio::test]
    async fn queued_dispatch_uses_the_sender_captured_at_enqueue_time() {
        let (runtime, controller, _directory) = test_controller();
        let session = test_session();
        runtime.save(session.clone()).expect("save busy session");
        controller.register_provider(Arc::new(MaterializationProvider {
            start_turn_id: Some("turn-queued-sender".to_string()),
            ..Default::default()
        }));

        let queued = controller
            .send_message(
                &session.id,
                ProviderMessageInput {
                    message_id: None,
                    trigger: None,
                    message: AiSessionMessageInput {
                        message: "queued".to_string(),
                        ..Default::default()
                    },
                    attachments: Vec::new(),
                    sender_control_plane_id: Some("cpl_queued".to_string()),
                },
            )
            .await
            .expect("queue while busy");
        assert_eq!(queued.action.action, "queue");
        assert_eq!(
            queued.session.queue.items[0]["senderControlPlaneId"],
            "cpl_queued"
        );
        runtime
            .update(&session.id, |session| {
                session.status = "idle".to_string();
                session.phase = "unknown".to_string();
                session.active_turn_id = None;
                Ok(true)
            })
            .expect("return to idle");

        let dispatched = controller
            .send_next_queued_message(&session.id)
            .await
            .expect("dispatch queued message")
            .expect("provider acknowledgement");
        assert!(dispatched.session.queue.items.is_empty());
        assert_eq!(
            dispatched.session.last_message_control_plane_id.as_deref(),
            Some("cpl_queued")
        );
    }

    fn create_input(
        cwd: &std::path::Path,
        client_request_id: Option<&str>,
    ) -> AiSessionCreateInput {
        AiSessionCreateInput {
            agent: "codex".to_string(),
            cwd: AiSessionRuntimePathInput {
                runtime_path_type: "runtime-path".to_string(),
                path: cwd.display().to_string(),
            },
            cwd_folder_id: Some("folder-new".to_string()),
            git_selection: None,
            workspace_selection: None,
            model_selection: Some(AiSessionModelSelection::entity(
                "model-new",
                "New model",
                Some("new-upstream".to_string()),
            )),
            reasoning_effort: Some("high".to_string()),
            story_id: Some("story-new".to_string()),
            message: AiSessionMessageInput {
                message: "hello".to_string(),
                client_request_id: client_request_id.map(str::to_string),
                ..Default::default()
            },
        }
    }

    struct PreserveInterruptProvider;

    #[derive(Default)]
    struct RecordingForkProvider {
        through_turn_ids: std::sync::Mutex<Vec<Option<String>>>,
        read_sessions: std::sync::atomic::AtomicUsize,
    }

    #[async_trait]
    impl AiSessionControlProvider for RecordingForkProvider {
        fn agent(&self) -> &str {
            "codex"
        }

        fn capability(&self) -> AiSessionProviderCapability {
            AiSessionProviderCapability {
                agent: "codex".to_string(),
                actions: AiSessionProviderActions::default(),
                permission_modes: Vec::new(),
                timeline: AiSessionProviderTimelineCapabilities::default(),
                model_selection: None,
                reasoning_effort: None,
                hierarchy: None,
                mentions: None,
                subscription: None,
            }
        }

        async fn fork_session(
            &self,
            _source: &AiSession,
            input: ProviderForkInput,
        ) -> Result<ProviderCreateResult, ProviderError> {
            self.through_turn_ids
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .push(input.through_turn_id);
            Ok(ProviderCreateResult {
                provider_session_id: "forked-provider-session".to_string(),
                cwd: input.cwd.unwrap_or_else(|| PathBuf::from("/workspace")),
                model_selection: None,
                reasoning_effort: None,
            })
        }

        async fn read_session(
            &self,
            provider_session_id: &str,
        ) -> Result<Option<crate::ProviderSessionSnapshot>, ProviderError> {
            assert_eq!(provider_session_id, "forked-provider-session");
            self.read_sessions
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Ok(None)
        }
    }

    fn forkable_session() -> AiSession {
        let mut session = test_session();
        session.status = "idle".to_string();
        session.phase = "unknown".to_string();
        session.active_turn_id = None;
        session.actions = Some(json!({ "fork": true }));
        session.title = Some("Fork source title".to_string());
        session.turns = Some(vec![json!({
            "id": "turn-public",
            "providerTurnId": "provider-turn-1",
            "userPrompt": "fork this turn",
            "status": "completed",
            "phase": "unknown",
        })]);
        session
    }

    #[async_trait]
    impl AiSessionControlProvider for PreserveInterruptProvider {
        fn agent(&self) -> &str {
            "claude"
        }

        fn capability(&self) -> AiSessionProviderCapability {
            AiSessionProviderCapability {
                agent: "claude".to_string(),
                actions: AiSessionProviderActions::default(),
                permission_modes: Vec::new(),
                timeline: AiSessionProviderTimelineCapabilities::default(),
                model_selection: None,
                reasoning_effort: None,
                hierarchy: None,
                mentions: None,
                subscription: None,
            }
        }

        fn interrupt_preserves_turn(&self) -> bool {
            true
        }

        async fn interrupt(&self, _session: &AiSession) -> Result<ProviderAction, ProviderError> {
            Ok(ProviderAction::simple("interrupt"))
        }
    }

    #[tokio::test]
    async fn acp_adapter_resolves_only_the_current_sessions_approval_and_cancel() {
        use crate::{AcpLaunch, AcpSessionProvider};
        use controlled_instance_protocol::AiSessionTimelineItem;

        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            let cwd = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../..")
                .canonicalize()
                .unwrap();
            let fixture = cwd.join("test/fixtures/fake-acp-agent.mjs");
            let directory = tempfile::tempdir().unwrap();
            let fixture_mode = Arc::new(std::sync::Mutex::new(String::new()));
            let launch_mode = fixture_mode.clone();
            let timeline_store = crate::AiSessionTimelineStore::from_directory(directory.path().join("timeline"));
            let provider = AcpSessionProvider::new("commandcode", move |_input| {
                Ok(AcpLaunch {
                    executable: PathBuf::from("node"),
                    args: vec![fixture.to_string_lossy().into_owned(), launch_mode.lock().unwrap().clone()],
                    env: BTreeMap::from([("PATH".into(), std::env::var("PATH").unwrap())]),
                    cleanup_dir: None,
                    session_home: None,
                })
            }, timeline_store.clone(), true);
            let created = provider.create_session(ProviderCreateInput {
                cwd, runtime_workspace_roots: Vec::new(), permission_mode: None,
                model_selection: None, reasoning_effort: None, story_agent_tools: None,
                appended_prompt: None,
            }).await.unwrap();
            let mut session = test_session();
            session.agent = "commandcode".into();
            session.provider_session_id = Some(created.provider_session_id);
            let mut events = provider.subscribe_events().unwrap();
            let observe = |_| -> futures_util::future::BoxFuture<'_, Result<(), ProviderError>> {
                Box::pin(async { Ok(()) })
            };
            session.cwd = Some(created.cwd.to_string_lossy().into_owned());
            let mut previous_approval = None;
            for mode in ["approval", "cancel", "tools", "exit-pending"] {
                let action = provider.start_message(&session, ProviderMessage {
                    message: mode.into(), attachments: Vec::new(), references: Vec::new(),
                    permission_mode: None, message_id: None, user_message_attachments: Vec::new(),
                    story_agent_tools: None,
                }).await.unwrap();
                assert!(events.try_recv().is_err());
                provider.message_acknowledged(&session, &action, true);
                assert!(matches!(events.recv().await.unwrap(), ProviderEvent::TimelineItem { item: AiSessionTimelineItem::UserMessage { .. }, .. }));
                if mode == "tools" {
                    loop {
                        if let ProviderEvent::TurnCompleted { status, .. } = events.recv().await.unwrap() {
                            assert_eq!(status.as_deref(), Some("completed"));
                            break;
                        }
                    }
                    let timeline = provider.turn_timeline(&session, action.turn_id.as_deref().unwrap()).await.unwrap();
                    assert!(matches!(timeline.items.as_slice(), [
                        AiSessionTimelineItem::UserMessage { .. },
                        AiSessionTimelineItem::AiMessage { text: before, .. },
                        AiSessionTimelineItem::Activity { output: Some(output), .. },
                        AiSessionTimelineItem::AiMessage { text: after, .. },
                    ] if before == "before" && output == "tool output" && after == "after"));
                    continue;
                }
                {
                    assert!(matches!(events.recv().await.unwrap(), ProviderEvent::AgentMessageDelta { delta, .. } if delta == "before approval"));
                    assert!(matches!(events.recv().await.unwrap(), ProviderEvent::ApprovalRequested { .. }));
                    let actions = provider.session_actions_for(&session, Some("waiting"));
                    let approval_id = actions["approvalRequest"]["id"].as_str();
                    assert_eq!(actions["approvalRequest"]["decisions"], json!(["allow"]));
                    assert_eq!(provider.resolve_approval_with_request(&session, "allow", Some("stale"), &observe).await.unwrap_err().code, "AI_SESSION_APPROVAL_STALE");
                    assert_eq!(provider.resolve_approval_with_request(&session, "deny", approval_id, &observe).await.unwrap_err().code, "AI_SESSION_APPROVAL_UNSUPPORTED");
                    if mode == "approval" {
                        previous_approval = approval_id.map(ToString::to_string);
                        provider.resolve_approval_with_request(&session, "allow", approval_id, &observe).await.unwrap();
                        assert!(matches!(events.recv().await.unwrap(), ProviderEvent::AgentMessageDelta { delta, .. } if delta == "approve-once"));
                    } else if mode == "cancel" {
                        let (first, second) = tokio::join!(provider.interrupt(&session), provider.interrupt(&session));
                        first.unwrap();
                        second.unwrap();
                    }
                    assert!(matches!(events.recv().await.unwrap(), ProviderEvent::TimelineItem { item: AiSessionTimelineItem::AiMessage { .. }, .. }));
                    assert!(matches!(events.recv().await.unwrap(), ProviderEvent::AgentMessageCompleted { .. }));
                }
                let expected = match mode { "approval" => "completed", "cancel" => "interrupted", _ => "failed" };
                let completion = tokio::time::timeout(std::time::Duration::from_secs(3), events.recv()).await.unwrap_or_else(|_| panic!("missing completion for {mode}")).unwrap();
                assert!(matches!(completion, ProviderEvent::TurnCompleted { status, .. } if status.as_deref() == Some(expected)));
                assert_eq!(provider.session_actions_for(&session, Some("idle"))["approval"], false);
            }
            provider.close().await;
            while matches!(events.try_recv(), Ok(ProviderEvent::ProviderSessionLifecycle { .. })) {}
            let retained = provider.timeline(&session).await.unwrap().items;
            for mode in ["no-load", "failed-load"] {
                *fixture_mode.lock().unwrap() = mode.into();
                provider.resume_session(&session).await.unwrap_err();
                assert_eq!(provider.timeline(&session).await.unwrap().items, retained);
            }
            fixture_mode.lock().unwrap().clear();
            provider.resume_session(&session).await.unwrap();
            assert_eq!(provider.timeline(&session).await.unwrap().items, retained);
            assert!(events.try_recv().is_err());
            provider.close().await;
            assert!(matches!(events.recv().await.unwrap(), ProviderEvent::ProviderSessionLifecycle { .. }));
            timeline_store.replace_items(session.provider_session_id.as_deref().unwrap(), vec![AiSessionTimelineItem::UserMessage {
                id: "turn-known".into(), turn_id: "turn-known".into(), text: "known prompt".into(), attachments: None,
            }]).unwrap();
            *fixture_mode.lock().unwrap() = "replay-known".into();
            provider.resume_session(&session).await.unwrap();
            let items = provider.timeline(&session).await.unwrap().items;
            assert!(matches!(items.as_slice(), [AiSessionTimelineItem::UserMessage { .. }, AiSessionTimelineItem::AiMessage { text, .. }] if text == "recovered reply"));
            assert!(events.try_recv().is_err());
            let action = provider.start_message(&session, ProviderMessage {
                message: "approval".into(), attachments: Vec::new(), references: Vec::new(),
                permission_mode: None, message_id: None, user_message_attachments: Vec::new(), story_agent_tools: None,
            }).await.unwrap();
            provider.message_acknowledged(&session, &action, true);
            while !matches!(events.recv().await.unwrap(), ProviderEvent::ApprovalRequested { .. }) {}
            assert_eq!(provider.resolve_approval_with_request(&session, "allow", previous_approval.as_deref(), &observe).await.unwrap_err().code, "AI_SESSION_APPROVAL_STALE");
            let restored = provider.session_actions_for(&session, Some("waiting"));
            provider.resolve_approval_with_request(&session, "allow", restored["approvalRequest"]["id"].as_str(), &observe).await.unwrap();
            while !matches!(events.recv().await.unwrap(), ProviderEvent::TurnCompleted { .. }) {}
            provider.close().await;
        }).await.unwrap();
    }

    #[tokio::test]
    async fn acp_adapter_projects_tool_calls_into_reusable_timeline_activities() {
        use crate::{AcpLaunch, AcpSessionProvider};
        use controlled_instance_protocol::{
            AiSessionTimelineActivityStatus, AiSessionTimelineItem,
        };

        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../..")
                .canonicalize()
                .unwrap();
            let fixture = root.join("test/fixtures/fake-acp-agent.mjs");
            let directory = tempfile::tempdir().unwrap();
            let provider = AcpSessionProvider::new(
                "gemini",
                move |_input| {
                    Ok(AcpLaunch {
                        executable: PathBuf::from("node"),
                        args: vec![fixture.to_string_lossy().into_owned(), "tool-kinds".into()],
                        env: BTreeMap::from([("PATH".into(), std::env::var("PATH").unwrap())]),
                        cleanup_dir: None,
                        session_home: None,
                    })
                },
                crate::AiSessionTimelineStore::from_directory(directory.path().join("timeline")),
                true,
            );
            let created = provider
                .create_session(ProviderCreateInput {
                    cwd: root,
                    runtime_workspace_roots: Vec::new(),
                    permission_mode: None,
                    model_selection: None,
                    reasoning_effort: None,
                    story_agent_tools: None,
                    appended_prompt: None,
                })
                .await
                .unwrap();
            let mut session = test_session();
            session.agent = "gemini".into();
            session.provider_session_id = Some(created.provider_session_id);
            session.cwd = Some(created.cwd.to_string_lossy().into_owned());
            let mut events = provider.subscribe_events().unwrap();
            let action = provider
                .start_message(
                    &session,
                    ProviderMessage {
                        message: "tool-kinds".into(),
                        attachments: Vec::new(),
                        references: Vec::new(),
                        permission_mode: None,
                        message_id: None,
                        user_message_attachments: Vec::new(),
                        story_agent_tools: None,
                    },
                )
                .await
                .unwrap();
            provider.message_acknowledged(&session, &action, true);
            let mut realtime = Vec::new();
            loop {
                match events.recv().await.unwrap() {
                    ProviderEvent::TimelineItem { item, .. } => {
                        if matches!(item, AiSessionTimelineItem::Activity { .. }) {
                            realtime.push(item);
                        }
                    }
                    ProviderEvent::TurnCompleted { status, .. } => {
                        assert_eq!(status.as_deref(), Some("completed"));
                        break;
                    }
                    _ => {}
                }
            }
            let timeline = provider.timeline(&session).await.unwrap();
            let activities = timeline
                .items
                .iter()
                .filter(|item| matches!(item, AiSessionTimelineItem::Activity { .. }))
                .collect::<Vec<_>>();
            assert_eq!(activities.len(), 7);
            let kinds = activities
                .iter()
                .map(|item| match item {
                    AiSessionTimelineItem::Activity { activity_kind, .. } => activity_kind.as_str(),
                    _ => unreachable!(),
                })
                .collect::<Vec<_>>();
            assert_eq!(
                kinds,
                [
                    "fileList",
                    "fileRead",
                    "fileChange",
                    "fileSearch",
                    "commandExecution",
                    "webFetch",
                    "dynamicToolCall",
                ]
            );
            assert!(matches!(
                activities[0],
                AiSessionTimelineItem::Activity {
                    activity_kind,
                    title,
                    status: Some(AiSessionTimelineActivityStatus::Completed),
                    summary: Some(summary),
                    output: Some(output),
                    paths: Some(paths),
                    ..
                } if activity_kind == "fileList"
                    && title == "List"
                    && summary == "/root"
                    && output == "- /root/notes.txt"
                    && paths == &vec!["/root".to_string()]
            ));
            assert!(matches!(
                activities[1],
                AiSessionTimelineItem::Activity {
                    activity_kind,
                    title,
                    status: Some(AiSessionTimelineActivityStatus::Completed),
                    summary: Some(summary),
                    output: Some(output),
                    paths: Some(paths),
                    ..
                } if activity_kind == "fileRead"
                    && title == "Read"
                    && summary == "notes.txt"
                    && output == "alpha"
                    && paths == &vec!["/root/notes.txt".to_string()]
            ));
            assert!(matches!(
                activities[2],
                AiSessionTimelineItem::Activity {
                    activity_kind,
                    title,
                    output: Some(output),
                    paths: Some(paths),
                    ..
                } if activity_kind == "fileChange"
                    && title == "File change"
                    && paths == &vec!["/root/notes.txt".to_string()]
                    && unified_change(output).contains("+after")
                    && unified_change(output).contains("-before")
            ));
            assert!(matches!(
                activities[3],
                AiSessionTimelineItem::Activity {
                    activity_kind,
                    title,
                    summary: Some(summary),
                    paths: Some(paths),
                    ..
                } if activity_kind == "fileSearch"
                    && title == "Search"
                    && summary == "needle in /root"
                    && paths == &vec!["/root".to_string()]
            ));
            assert!(matches!(
                activities[4],
                AiSessionTimelineItem::Activity {
                    activity_kind,
                    title,
                    input: Some(input),
                    output: Some(output),
                    exit_code: Some(0),
                    ..
                } if activity_kind == "commandExecution"
                    && title == "Command"
                    && input == "printf hi"
                    && output == "hi"
            ));
            assert!(matches!(
                activities[5],
                AiSessionTimelineItem::Activity {
                    activity_kind,
                    title,
                    summary: Some(summary),
                    output: Some(output),
                    ..
                } if activity_kind == "webFetch"
                    && title == "Fetch URL"
                    && summary == "https://example.com/docs"
                    && output == "page"
            ));
            assert!(matches!(
                activities[6],
                AiSessionTimelineItem::Activity {
                    activity_kind,
                    title,
                    input: Some(input),
                    output: Some(output),
                    ..
                } if activity_kind == "dynamicToolCall"
                    && title == "Custom tool"
                    && input == "{\"value\":1}"
                    && output == "{\"ok\":true}"
            ));
            assert!(realtime.iter().any(|item| matches!(
                item,
                AiSessionTimelineItem::Activity {
                    activity_kind,
                    title,
                    output: Some(output),
                    ..
                } if activity_kind == "reasoning"
                    && title == "Reasoning"
                    && output == "reasoned"
            )));
            assert!(timeline.items.iter().all(|item| !matches!(
                item,
                AiSessionTimelineItem::Activity { activity_kind, .. }
                    if activity_kind == "reasoning"
            )));
            assert!(matches!(
                timeline.items.last(),
                Some(AiSessionTimelineItem::AiMessage { text, .. }) if text == "after"
            ));
            provider.close().await;
        })
        .await
        .unwrap();
    }

    fn unified_change(output: &str) -> String {
        serde_json::from_str::<serde_json::Value>(output)
            .ok()
            .and_then(|value| value[0]["diff"].as_str().map(ToString::to_string))
            .unwrap_or_default()
    }

    #[tokio::test]
    async fn acp_adapter_sends_attachments_and_preserves_user_message_metadata() {
        use crate::{AcpLaunch, AcpSessionProvider};
        use controlled_instance_protocol::{
            AiSessionAttachmentContentState, AiSessionAttachmentKind,
            AiSessionConversationAttachment, AiSessionMessageAttachmentMeta,
            AiSessionMessageAttachmentSourceType, AiSessionTimelineItem,
        };

        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            let cwd = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../..")
                .canonicalize()
                .unwrap();
            let fixture = cwd.join("test/fixtures/fake-acp-agent.mjs");
            let directory = tempfile::tempdir().unwrap();
            let timeline_store = crate::AiSessionTimelineStore::from_directory(directory.path().join("timeline"));
            let provider = AcpSessionProvider::new("commandcode", move |_input| {
                Ok(AcpLaunch {
                    executable: PathBuf::from("node"),
                    args: vec![fixture.to_string_lossy().into_owned(), "image".into()],
                    env: BTreeMap::from([("PATH".into(), std::env::var("PATH").unwrap())]),
                    cleanup_dir: None,
                    session_home: None,
                })
            }, timeline_store.clone(), true);
            let created = provider.create_session(ProviderCreateInput {
                cwd: cwd.clone(), runtime_workspace_roots: Vec::new(), permission_mode: None,
                model_selection: None, reasoning_effort: None, story_agent_tools: None,
                appended_prompt: None,
            }).await.unwrap();
            let mut session = test_session();
            session.agent = "commandcode".into();
            session.provider_session_id = Some(created.provider_session_id);
            session.cwd = Some(created.cwd.to_string_lossy().into_owned());
            let files = tempfile::tempdir().unwrap();
            let file_path = files.path().join("notes.txt");
            let image_path = files.path().join("pixel.png");
            std::fs::write(&file_path, b"notes").unwrap();
            std::fs::write(&image_path, [137, 80, 78, 71]).unwrap();
            let user_attachments = vec![
                AiSessionConversationAttachment {
                    id: "att-file".into(), kind: AiSessionAttachmentKind::File,
                    name: "notes.txt".into(), mime: "text/plain".into(), size: 5,
                    content_state: AiSessionAttachmentContentState::Available,
                },
                AiSessionConversationAttachment {
                    id: "att-image".into(), kind: AiSessionAttachmentKind::Image,
                    name: "pixel.png".into(), mime: "image/png".into(), size: 4,
                    content_state: AiSessionAttachmentContentState::Available,
                },
            ];
            let mut events = provider.subscribe_events().unwrap();
            let action = provider.start_message(&session, ProviderMessage {
                message: "attachments".into(),
                attachments: vec![
                    ProviderAttachment {
                        meta: AiSessionMessageAttachmentMeta {
                            id: "att-file".into(), kind: AiSessionAttachmentKind::File,
                            name: "notes.txt".into(), mime: "text/plain".into(), size: 5,
                            source_type: AiSessionMessageAttachmentSourceType::RuntimePath,
                        },
                        path: file_path,
                        source: ProviderAttachmentSource::RuntimePath,
                        runtime_path: None,
                    },
                    ProviderAttachment {
                        meta: AiSessionMessageAttachmentMeta {
                            id: "att-image".into(), kind: AiSessionAttachmentKind::Image,
                            name: "pixel.png".into(), mime: "image/png".into(), size: 4,
                            source_type: AiSessionMessageAttachmentSourceType::RuntimePath,
                        },
                        path: image_path,
                        source: ProviderAttachmentSource::RuntimePath,
                        runtime_path: None,
                    },
                ],
                references: Vec::new(), permission_mode: None, message_id: None,
                user_message_attachments: user_attachments.clone(), story_agent_tools: None,
            }).await.unwrap();
            provider.message_acknowledged(&session, &action, true);
            loop {
                if matches!(events.recv().await.unwrap(), ProviderEvent::TurnCompleted { .. }) {
                    break;
                }
            }
            let items = provider.turn_timeline(&session, action.turn_id.as_deref().unwrap()).await.unwrap().items;
            assert!(matches!(&items[0], AiSessionTimelineItem::UserMessage { attachments: Some(values), .. } if *values == user_attachments));
            assert!(matches!(&items[1], AiSessionTimelineItem::AiMessage { text, .. } if text == "text,resource_link,image:image/png"));
            provider.close().await;
        }).await.unwrap();
    }

    #[tokio::test]
    async fn interrupt_preserving_providers_wait_for_the_authoritative_completion_event() {
        let (runtime, controller, _directory) = test_controller();
        let mut session = test_session();
        session.agent = "claude".to_string();
        session.status = "running".to_string();
        session.phase = "responding".to_string();
        session.turns = Some(vec![json!({
            "id": "turn-1",
            "providerTurnId": "provider-turn-1",
            "userPrompt": "preserve this turn",
            "status": "running",
            "phase": "responding",
        })]);
        runtime.save(session).expect("save claude session");
        controller.register_provider(Arc::new(PreserveInterruptProvider));

        let result = controller
            .interrupt("ses_0000000000001")
            .await
            .expect("interrupt");

        assert_eq!(result.session.status, "running");
        assert_eq!(result.session.phase, "unknown");
        assert_eq!(result.session.active_turn_id.as_deref(), Some("turn-1"));
        assert_eq!(
            result.session.turns.as_ref().expect("turns")[0]["status"],
            "running"
        );
        assert_eq!(
            result.session.actions.as_ref().expect("actions")["interrupt"],
            true
        );
    }

    #[tokio::test]
    async fn fork_rejects_an_unknown_public_turn_before_provider_dispatch() {
        let (runtime, controller, _directory) = test_controller();
        let provider = Arc::new(RecordingForkProvider::default());
        controller.register_provider(provider.clone());
        runtime
            .save(forkable_session())
            .expect("save forkable session");

        let error = controller
            .fork_session(
                "ses_0000000000001",
                ProviderForkInput {
                    through_turn_id: Some("turn-unknown".to_string()),
                    cwd: None,
                    story_agent_tools: None,
                },
            )
            .await
            .expect_err("unknown public turn must fail");

        assert_eq!(error.code, "AI_SESSION_FORK_TURN_NOT_FOUND");
        assert_eq!(error.status_code, 404);
        assert!(provider
            .through_turn_ids
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .is_empty());
    }

    #[tokio::test]
    async fn fork_maps_the_public_turn_to_the_provider_turn_id() {
        let (runtime, controller, _directory) = test_controller();
        let provider = Arc::new(RecordingForkProvider::default());
        controller.register_provider(provider.clone());
        runtime
            .save(forkable_session())
            .expect("save forkable session");

        let result = controller
            .fork_session(
                "ses_0000000000001",
                ProviderForkInput {
                    through_turn_id: Some("turn-public".to_string()),
                    cwd: None,
                    story_agent_tools: None,
                },
            )
            .await
            .expect("fork session");

        assert_eq!(result.provider_session_id, "forked-provider-session");
        let forked = runtime
            .get(&result.ai_session_id)
            .expect("forked AI session");
        assert_eq!(forked.title.as_deref(), Some("Fork source title"));
        assert_eq!(
            provider
                .through_turn_ids
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .as_slice(),
            &[Some("provider-turn-1".to_string())]
        );
    }

    #[tokio::test]
    async fn fork_rejects_a_reused_provider_session_without_direct_session_identity() {
        let (runtime, controller, _directory) = test_controller();
        controller.register_provider(Arc::new(RecordingForkProvider::default()));
        runtime
            .save(forkable_session())
            .expect("save forkable session");
        let mut existing = test_session();
        existing.id = "ses_0000000000002".to_string();
        existing.creation_source = "app-session".to_string();
        existing.app_session_id = Some("aps_0000000000001".to_string());
        existing.provider_session_id = Some("forked-provider-session".to_string());
        runtime.save(existing).expect("save existing session");

        let error = controller
            .fork_session(
                "ses_0000000000001",
                ProviderForkInput {
                    through_turn_id: None,
                    cwd: None,
                    story_agent_tools: None,
                },
            )
            .await
            .expect_err("non-independent fork target");

        assert_eq!(error.code, "AI_SESSION_FORK_INVALID_RESPONSE");
        assert_eq!(error.status_code, 502);
    }

    #[tokio::test]
    async fn fork_recovery_reads_the_provider_session_before_materializing() {
        let (_runtime, controller, _directory) = test_controller();
        let provider = Arc::new(RecordingForkProvider::default());
        controller.register_provider(provider.clone());

        controller
            .read_session("codex", "forked-provider-session")
            .await
            .expect("read provider session");

        assert_eq!(
            provider
                .read_sessions
                .load(std::sync::atomic::Ordering::Relaxed),
            1
        );
    }

    #[tokio::test]
    async fn sub_agent_snapshot_and_child_lifecycle_update_the_parent_session() {
        let (runtime, controller, _directory) = test_controller();
        assert!(
            controller
                .apply_scoped_provider_event(
                    "codex",
                    ProviderEvent::SubAgentSnapshot {
                        provider_session_id: "thread-1".to_string(),
                        sub_agents: vec![json!({
                            "threadId": "sub-1",
                            "path": "researcher",
                            "status": "running",
                            "updatedAt": "2026-11-02T00:00:00.000Z"
                        })],
                    }
                )
                .await
        );
        let session = runtime.get("ses_0000000000001").expect("session");
        assert_eq!(session.sub_agents[0]["threadId"], "sub-1");
        assert_eq!(session.sub_agents[0]["status"], "running");

        controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::ThreadSnapshot {
                    provider_session_id: "sub-1".to_string(),
                    cwd: None,
                    name: None,
                    model: None,
                    model_provider: None,
                    model_selection: None,
                    reasoning_effort: None,
                    status: "failed".to_string(),
                    phase: None,
                },
            )
            .await;
        let session = runtime.get("ses_0000000000001").expect("session");
        assert!(session.sub_agents.is_empty());

        controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::SubAgentActivity {
                    provider_session_id: "thread-1".to_string(),
                    updates: vec![json!({
                        "threadId": "sub-1",
                        "status": "running",
                        "path": "researcher",
                        "activity": "interacted",
                        "observation": "activity"
                    })],
                },
            )
            .await;
        let session = runtime.get("ses_0000000000001").expect("session");
        assert!(session.sub_agents.is_empty());
        controller
            .record_sub_agent_lifecycle("codex", "sub-1", "running", None)
            .await;
        let session = runtime.get("ses_0000000000001").expect("session");
        assert_eq!(session.sub_agents[0]["activity"], "interacted");

        controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::ThreadClosed {
                    provider_session_id: "sub-1".to_string(),
                },
            )
            .await;
        let session = runtime.get("ses_0000000000001").expect("session");
        assert!(session.sub_agents.is_empty());
        controller
            .record_sub_agent_lifecycle("codex", "sub-1", "running", None)
            .await;
        let session = runtime.get("ses_0000000000001").expect("session");
        assert_eq!(session.sub_agents[0]["status"], "running");
    }

    #[test]
    fn create_fingerprint_ignores_only_the_idempotency_key() {
        let mut input = AiSessionCreateInput {
            agent: "codex".to_string(),
            cwd: AiSessionRuntimePathInput {
                runtime_path_type: "runtime-path".to_string(),
                path: "/workspace".to_string(),
            },
            cwd_folder_id: None,
            git_selection: None,
            workspace_selection: None,
            model_selection: None,
            reasoning_effort: None,
            story_id: None,
            message: AiSessionMessageInput {
                message: "hello".to_string(),
                client_request_id: Some("one".to_string()),
                ..Default::default()
            },
        };
        let first = create_fingerprint(&input, &AiSessionManagedCreateOptions::default())
            .expect("fingerprint");
        input.message.client_request_id = Some("two".to_string());
        assert_eq!(
            first,
            create_fingerprint(&input, &AiSessionManagedCreateOptions::default())
                .expect("fingerprint")
        );
        input.message.message = "different".to_string();
        assert_ne!(
            first,
            create_fingerprint(&input, &AiSessionManagedCreateOptions::default())
                .expect("fingerprint")
        );
    }

    #[tokio::test]
    async fn create_reconciles_a_reused_provider_session_with_the_requested_metadata() {
        let (runtime, controller, directory) = test_controller();
        let provider = Arc::new(MaterializationProvider::default());
        controller.register_provider(provider.clone());
        let mut reused = test_session();
        reused.id = "ses_0000000000002".to_string();
        reused.provider_session_id = Some("thread-reused".to_string());
        reused.status = "idle".to_string();
        reused.phase = "unknown".to_string();
        reused.active_turn_id = None;
        reused.cwd_folder_id = Some("folder-old".to_string());
        reused.story_id = Some("story-old".to_string());
        reused.model_selection = Some(json!({
            "modelEntityId": "model-old",
            "modelName": "Old model"
        }));
        reused.reasoning_effort = Some("low".to_string());
        runtime.save(reused).expect("save reused session");

        let result = controller
            .create_managed_session(
                create_input(directory.path(), None),
                AiSessionManagedCreateOptions::default(),
            )
            .await
            .expect("create with reused provider session");

        assert_eq!(result.ai_session_id, "ses_0000000000002");
        let session = runtime.get("ses_0000000000002").expect("reused session");
        assert_eq!(session.cwd_folder_id.as_deref(), Some("folder-new"));
        assert_eq!(session.story_id.as_deref(), Some("story-new"));
        assert_eq!(session.reasoning_effort.as_deref(), Some("high"));
        assert_eq!(
            session.model_selection,
            Some(json!({
                "modelEntityId": "model-new",
                "modelName": "New model",
                "modelUpstreamName": "new-upstream"
            }))
        );
        assert_eq!(
            provider
                .create_calls
                .load(std::sync::atomic::Ordering::Relaxed),
            1
        );
    }

    #[tokio::test]
    async fn create_maps_first_turn_timeout_to_materialization_failed_and_compensates() {
        let (runtime, controller, directory) = test_controller();
        let provider = Arc::new(MaterializationProvider {
            start_delay: std::time::Duration::from_millis(200),
            ..Default::default()
        });
        controller.register_provider(provider.clone());

        let error = controller
            .create_managed_session(
                create_input(directory.path(), None),
                AiSessionManagedCreateOptions {
                    materialization_timeout: Some(std::time::Duration::from_millis(10)),
                    ..Default::default()
                },
            )
            .await
            .expect_err("materialization must time out");

        assert_eq!(error.code, "AI_SESSION_MATERIALIZATION_FAILED");
        assert_eq!(error.status_code, 502);
        assert_eq!(
            error.message,
            "Provider materialization timed out after 10ms."
        );
        assert_eq!(
            provider
                .delete_calls
                .load(std::sync::atomic::Ordering::Relaxed),
            1
        );
        assert!(!runtime
            .list()
            .iter()
            .any(|session| session.provider_session_id.as_deref() == Some("thread-reused")));
    }

    #[tokio::test]
    async fn concurrent_sends_with_the_same_client_request_share_the_failed_operation() {
        let (runtime, controller, _directory) = test_controller();
        let mut session = test_session();
        session.status = "idle".to_string();
        session.phase = "unknown".to_string();
        session.active_turn_id = None;
        runtime.save(session).expect("save idle session");
        let provider = Arc::new(MaterializationProvider {
            start_delay: std::time::Duration::from_millis(50),
            start_error: true,
            ..Default::default()
        });
        controller.register_provider(provider.clone());
        let input = ProviderMessageInput {
            message_id: None,
            trigger: None,
            message: AiSessionMessageInput {
                message: "hello".to_string(),
                client_request_id: Some("request-1".to_string()),
                ..Default::default()
            },
            attachments: Vec::new(),
            sender_control_plane_id: None,
        };

        let first = controller.send_message("ses_0000000000001", input.clone());
        let second = controller.send_message("ses_0000000000001", input);
        let (first, second) = tokio::join!(first, second);

        assert_eq!(
            first.expect_err("first send").message,
            "provider start failed"
        );
        assert_eq!(
            second.expect_err("second send").message,
            "provider start failed"
        );
        assert_eq!(
            provider
                .start_calls
                .load(std::sync::atomic::Ordering::Relaxed),
            1
        );
    }

    #[tokio::test]
    async fn fork_requires_an_explicit_provider_capability_before_dispatch() {
        let (_runtime, controller, _directory) = test_controller();

        let error = controller
            .fork_session(
                "ses_0000000000001",
                ProviderForkInput {
                    through_turn_id: None,
                    cwd: None,
                    story_agent_tools: None,
                },
            )
            .await
            .expect_err("missing capability must fail closed");

        assert_eq!(error.code, "AI_SESSION_FORK_UNSUPPORTED");
    }

    #[test]
    fn provider_capability_defaults_do_not_expose_unsupported_actions() {
        let actions = AiSessionProviderActions::default();
        assert!(!actions.create);
        let timeline = AiSessionProviderTimelineCapabilities::default();
        assert!(!timeline.live_items);
    }

    struct WorkspaceMentionsProvider;

    #[async_trait]
    impl AiSessionControlProvider for WorkspaceMentionsProvider {
        fn agent(&self) -> &str {
            "claude"
        }

        fn capability(&self) -> AiSessionProviderCapability {
            AiSessionProviderCapability {
                agent: "claude".to_string(),
                actions: AiSessionProviderActions::default(),
                permission_modes: Vec::new(),
                timeline: AiSessionProviderTimelineCapabilities::default(),
                model_selection: None,
                reasoning_effort: None,
                hierarchy: None,
                mentions: Some(
                    controlled_instance_protocol::AiSessionMentionCapabilities::files_and_directories(),
                ),
                subscription: None,
            }
        }

        async fn start_message(
            &self,
            _session: &AiSession,
            _input: ProviderMessage,
        ) -> Result<ProviderAction, ProviderError> {
            unreachable!("reference validation happens before provider dispatch")
        }
    }

    #[tokio::test]
    async fn structured_references_follow_the_provider_mention_capability() {
        let (_runtime, controller, _directory) = test_controller();
        controller.register_provider(Arc::new(WorkspaceMentionsProvider));
        let mut session = test_session();
        session.agent = "claude".to_string();

        let error = controller
            .validate_references(
                &session,
                &[AiSessionReference {
                    kind: "skill".to_string(),
                    name: "Docs".to_string(),
                    path: "/workspace/docs/SKILL.md".to_string(),
                }],
            )
            .await
            .expect_err("Claude does not consume structured references");

        assert_eq!(error.code, "AI_SESSION_REFERENCES_UNSUPPORTED");
    }

    #[tokio::test]
    async fn message_deltas_stay_transient_until_the_completed_message_arrives() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let runtime = Arc::new(AiSessionRuntime::new("test", None));
        runtime.save(test_session()).expect("save session");
        let attachments = Arc::new(AiSessionConversationAttachmentStore::new(directory.path()));
        let controller = AiSessionController::new(
            runtime.clone(),
            attachments.clone(),
            Arc::new(attachments.draft_streams()),
            None,
        );

        let changed = controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::AgentMessageDelta {
                    provider_session_id: "thread-1".to_string(),
                    turn_id: "turn-1".to_string(),
                    item_id: "item-1".to_string(),
                    delta: "partial".to_string(),
                },
            )
            .await;
        assert!(!changed);
        let session = runtime.get("ses_0000000000001").expect("session");
        assert_eq!(session.last_message, None);
        assert_eq!(session.last_message_item_id, None);

        let changed = controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::AgentMessageCompleted {
                    provider_session_id: "thread-1".to_string(),
                    turn_id: "turn-1".to_string(),
                    item_id: "item-1".to_string(),
                    text: "partial complete".to_string(),
                    observed_at: None,
                },
            )
            .await;
        assert!(changed);
        let session = runtime.get("ses_0000000000001").expect("session");
        assert_eq!(session.last_message.as_deref(), Some("partial complete"));
        assert_eq!(session.last_message_item_id.as_deref(), Some("item-1"));
    }

    #[tokio::test]
    async fn provider_snapshots_update_app_created_sessions_by_provider_identity() {
        let runtime = Arc::new(AiSessionRuntime::new("test", None));
        let mut session = test_session();
        session.creation_source = "app-session".to_string();
        session.app_session_id = Some("app_0000000000001".to_string());
        session.app_id = Some("codex".to_string());
        runtime.save(session).expect("save session");
        let directory = tempfile::tempdir().expect("temporary directory");
        let attachments = Arc::new(AiSessionConversationAttachmentStore::new(directory.path()));
        let controller = AiSessionController::new(
            runtime.clone(),
            attachments.clone(),
            Arc::new(attachments.draft_streams()),
            None,
        );

        let changed = controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::ThreadSnapshot {
                    provider_session_id: "thread-1".to_string(),
                    cwd: None,
                    name: Some("Renamed in Codex".to_string()),
                    model: None,
                    model_provider: None,
                    model_selection: None,
                    reasoning_effort: Some("high".to_string()),
                    status: "idle".to_string(),
                    phase: Some("unknown".to_string()),
                },
            )
            .await;

        assert!(changed);
        let updated = runtime.get("ses_0000000000001").expect("session");
        assert_eq!(updated.creation_source, "app-session");
        assert_eq!(updated.title.as_deref(), Some("Renamed in Codex"));
        assert_eq!(updated.status, "idle");
        assert_eq!(updated.reasoning_effort.as_deref(), Some("high"));
    }

    #[tokio::test]
    async fn open_code_discovery_adopts_an_unknown_provider_session_once() {
        let (runtime, controller, _directory) = test_controller();
        let event = || ProviderEvent::ThreadDiscovered {
            provider_session_id: "opencode-1".to_string(),
            cwd: "/workspace".to_string(),
            name: Some("External OpenCode session".to_string()),
            model_selection: Some(AiSessionModelSelection::entity(
                "model_entity_1",
                "GPT 5.1",
                Some("gpt-5.1".to_string()),
            )),
            reasoning_effort: Some("high".to_string()),
            status: "running".to_string(),
            phase: Some("responding".to_string()),
            active_turn_id: Some("turn-opencode-1".to_string()),
            parent_provider_session_id: Some("opencode-parent".to_string()),
        };

        assert!(
            controller
                .apply_scoped_provider_event("opencode", event())
                .await
        );
        assert!(
            !controller
                .apply_scoped_provider_event("opencode", event())
                .await
        );

        let sessions = runtime
            .list()
            .into_iter()
            .filter(|session| session.provider_session_id.as_deref() == Some("opencode-1"))
            .collect::<Vec<_>>();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].agent, "opencode");
        assert_eq!(
            sessions[0].title.as_deref(),
            Some("External OpenCode session")
        );
        assert_eq!(sessions[0].status, "running");
        assert_eq!(
            sessions[0].active_turn_id.as_deref(),
            Some("turn-opencode-1")
        );
        assert_eq!(
            sessions[0]
                .model_selection
                .as_ref()
                .and_then(|selection| selection.get("modelEntityId"))
                .and_then(Value::as_str),
            Some("model_entity_1")
        );
        assert_eq!(
            sessions[0].lineage.as_ref().and_then(|lineage| {
                lineage
                    .get("parentProviderSessionId")
                    .and_then(Value::as_str)
            }),
            Some("opencode-parent")
        );
    }

    #[tokio::test]
    async fn a_provider_approval_never_changes_an_equal_id_owned_by_another_agent() {
        let (runtime, controller, _directory) = test_controller();
        for agent in ["gemini", "commandcode", "dsh"] {
            assert!(
                controller
                    .apply_scoped_provider_event(
                        agent,
                        ProviderEvent::ThreadDiscovered {
                            provider_session_id: "shared-acp-session".to_string(),
                            cwd: "/workspace".to_string(),
                            name: None,
                            model_selection: None,
                            reasoning_effort: None,
                            status: "running".to_string(),
                            phase: None,
                            active_turn_id: None,
                            parent_provider_session_id: None,
                        }
                    )
                    .await
            );
        }
        assert!(
            controller
                .apply_scoped_provider_event(
                    "commandcode",
                    ProviderEvent::ApprovalRequested {
                        provider_session_id: "shared-acp-session".to_string(),
                        turn_id: None,
                        summary: "Review operation".to_string(),
                        kind: "permission".to_string(),
                        item_id: None,
                    }
                )
                .await
        );
        let sessions = runtime.list();
        for agent in ["gemini", "commandcode", "dsh"] {
            let session = sessions
                .iter()
                .find(|session| session.agent == agent)
                .unwrap();
            assert_eq!(
                session.status,
                if agent == "commandcode" {
                    "waiting"
                } else {
                    "running"
                }
            );
        }
    }

    struct TestObservedModelResolver;

    impl AiSessionModelSelectionResolver for TestObservedModelResolver {
        fn resolve(
            &self,
            _agent: &str,
            requested: Option<&AiSessionModelSelection>,
            _intent: AiSessionModelSelectionIntent,
        ) -> Result<Option<AiSessionModelSelection>, ProviderError> {
            Ok(requested.cloned())
        }

        fn supports_observed_model_projection(&self, agent: &str) -> bool {
            agent == "codex"
        }

        fn project_observed_model_selection(
            &self,
            _agent: &str,
            model_provider: &str,
            model: &str,
        ) -> Option<AiSessionModelSelection> {
            (model_provider == "task-handoff-model-primary").then(|| {
                AiSessionModelSelection::entity(
                    "model-primary",
                    "Primary Label",
                    Some(model.to_string()),
                )
            })
        }
    }

    #[tokio::test]
    async fn provider_snapshots_project_observed_models_into_public_identity() {
        let runtime = Arc::new(AiSessionRuntime::new("test", None));
        let mut session = test_session();
        session.creation_source = "app-session".to_string();
        session.app_session_id = Some("app_0000000000001".to_string());
        runtime.save(session).expect("save session");
        let directory = tempfile::tempdir().expect("temporary directory");
        let attachments = Arc::new(AiSessionConversationAttachmentStore::new(directory.path()));
        let controller = AiSessionController::new(
            runtime.clone(),
            attachments.clone(),
            Arc::new(attachments.draft_streams()),
            None,
        );
        controller.set_model_selection_resolver(Arc::new(TestObservedModelResolver));

        let changed = controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::ThreadSnapshot {
                    provider_session_id: "thread-1".to_string(),
                    cwd: None,
                    name: None,
                    model: Some("upstream-primary".to_string()),
                    model_provider: Some("task-handoff-model-primary".to_string()),
                    model_selection: None,
                    reasoning_effort: None,
                    status: "idle".to_string(),
                    phase: None,
                },
            )
            .await;

        assert!(changed);
        let updated = runtime.get("ses_0000000000001").expect("session");
        assert_eq!(
            updated.model_selection,
            Some(json!({
                "modelEntityId": "model-primary",
                "modelName": "Primary Label",
                "modelUpstreamName": "upstream-primary"
            }))
        );
    }

    #[tokio::test]
    async fn goal_trigger_stays_with_the_original_turn_after_pause_and_completion() {
        let (runtime, controller, _directory) = test_controller();
        let goal = |status| ProviderEvent::GoalUpdated {
            provider_session_id: "thread-1".to_string(),
            goal: Some(AiSessionGoal {
                objective: "original".to_string(),
                status,
                token_budget: None,
                tokens_used: 0,
                time_used_seconds: 0,
            }),
        };
        let start = |id: &str| ProviderEvent::TurnStarted {
            provider_session_id: "thread-1".to_string(),
            turn_id: id.to_string(),
            started_at: None,
        };
        for event in [
            goal(AiSessionGoalStatus::Active),
            start("auto"),
            ProviderEvent::AdapterSnapshot {
                provider_session_id: "thread-1".to_string(),
                snapshot: Box::new(crate::ProviderSessionSnapshot {
                    cwd: String::new(),
                    title: String::new(),
                    model_selection: None,
                    reasoning_effort: None,
                    status: "running".to_string(),
                    phase: "thinking".to_string(),
                    turns: vec![json!({"id": "auto", "status": "running"})],
                    active_turn_id: Some("auto".to_string()),
                    user_prompt: Some("previous prompt".to_string()),
                    last_message: None,
                    last_message_item_id: None,
                    summary: None,
                    error: None,
                    current_tool: None,
                    tool_calls_since_last_message: 0,
                    sub_agents: None,
                    merge_existing_sub_agents: false,
                }),
            },
            goal(AiSessionGoalStatus::Paused),
            ProviderEvent::TurnCompleted {
                provider_session_id: "thread-1".to_string(),
                turn_id: Some("auto".to_string()),
                status: Some("completed".to_string()),
                error: None,
                completed_at: None,
            },
            start("other"),
            goal(AiSessionGoalStatus::Active),
            start("manual"),
            ProviderEvent::UserMessage {
                provider_session_id: "thread-1".to_string(),
                turn_id: "manual".to_string(),
                item_id: "input".to_string(),
                text: "manual input".to_string(),
                observed_at: None,
                completed: true,
            },
        ] {
            controller.apply_scoped_provider_event("codex", event).await;
        }
        let session = runtime.get("ses_0000000000001").expect("session");
        let restored =
            crate::persistence::decode_persisted_session(&json!(session)).expect("restored");
        let turns = restored.turns.as_ref().expect("turns");
        assert_eq!(turns[0]["goalTriggerObjective"], "original");
        assert!(turns[1].get("goalTriggerObjective").is_none());
        assert!(turns[2].get("goalTriggerObjective").is_none());
        assert_eq!(restored.conversation_turns()[0]["id"], "auto");
        let history = crate::history::AiSessionHistoryStore::turns_for_session(&restored);
        assert_eq!(history[0]["goalTriggerObjective"], "original");
    }

    #[tokio::test]
    async fn turn_completion_clears_stale_response_only_for_the_first_completion() {
        let (runtime, controller, _directory) = test_controller();
        runtime
            .update("ses_0000000000001", |session| {
                session.summary = Some("stale summary".to_string());
                session.last_message = Some("stale response".to_string());
                session.last_message_item_id = Some("message-1".to_string());
                session.turns = Some(vec![json!({
                    "id": "turn-1",
                    "providerTurnId": "turn-1",
                    "userPrompt": "complete this turn",
                    "status": "running",
                    "phase": "thinking",
                    "revision": 1,
                    "startedAt": "2026-11-02T00:00:00.000Z",
                    "updatedAt": "2026-11-02T00:00:00.000Z"
                })]);
                Ok(true)
            })
            .expect("seed response");

        controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::TurnCompleted {
                    provider_session_id: "thread-1".to_string(),
                    turn_id: Some("turn-1".to_string()),
                    status: Some("completed".to_string()),
                    error: None,
                    completed_at: Some("2026-11-02T00:01:00.000Z".to_string()),
                },
            )
            .await;
        let completed = runtime.get("ses_0000000000001").expect("completed session");
        assert_eq!(completed.summary, None);
        assert_eq!(completed.last_message, None);
        assert_eq!(completed.last_message_item_id.as_deref(), Some("message-1"));

        runtime
            .update("ses_0000000000001", |session| {
                session.summary = Some("kept summary".to_string());
                session.last_message = Some("kept response".to_string());
                Ok(true)
            })
            .expect("seed duplicate completion");
        controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::TurnCompleted {
                    provider_session_id: "thread-1".to_string(),
                    turn_id: Some("turn-1".to_string()),
                    status: Some("completed".to_string()),
                    error: None,
                    completed_at: Some("2026-11-02T00:02:00.000Z".to_string()),
                },
            )
            .await;
        let duplicate = runtime
            .get("ses_0000000000001")
            .expect("duplicate completion session");
        assert_eq!(duplicate.summary.as_deref(), Some("kept summary"));
        assert_eq!(duplicate.last_message.as_deref(), Some("kept response"));
    }

    #[tokio::test]
    async fn parallel_tools_are_tracked_by_id_without_double_counting() {
        let (runtime, controller, _directory) = test_controller();
        let first = json!({
            "id": "tool-a",
            "kind": "commandExecution",
            "name": "Command A"
        });
        let second = json!({
            "id": "tool-b",
            "kind": "commandExecution",
            "name": "Command B"
        });
        for item in [first.clone(), second.clone(), first.clone()] {
            controller
                .apply_scoped_provider_event(
                    "codex",
                    ProviderEvent::ToolActivity {
                        provider_session_id: "thread-1".to_string(),
                        turn_id: Some("turn-1".to_string()),
                        item,
                        running: true,
                        observed_at: None,
                    },
                )
                .await;
        }
        let running = runtime.get("ses_0000000000001").expect("running session");
        assert_eq!(
            running
                .current_tool
                .as_ref()
                .and_then(|tool| tool.get("id"))
                .and_then(Value::as_str),
            Some("tool-b")
        );
        assert_eq!(running.tool_calls_since_last_message, 2);
        assert_eq!(running.counters.tool_calls, 0);

        controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::ToolActivity {
                    provider_session_id: "thread-1".to_string(),
                    turn_id: Some("turn-1".to_string()),
                    item: first,
                    running: false,
                    observed_at: None,
                },
            )
            .await;
        let after_first = runtime.get("ses_0000000000001").expect("first completed");
        assert_eq!(
            after_first
                .current_tool
                .as_ref()
                .and_then(|tool| tool.get("id"))
                .and_then(Value::as_str),
            Some("tool-b")
        );
        assert_eq!(after_first.tool_calls_since_last_message, 2);
        assert_eq!(after_first.counters.tool_calls, 0);

        controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::ToolActivity {
                    provider_session_id: "thread-1".to_string(),
                    turn_id: Some("turn-1".to_string()),
                    item: second,
                    running: false,
                    observed_at: None,
                },
            )
            .await;
        let after_second = runtime.get("ses_0000000000001").expect("second completed");
        assert!(after_second.current_tool.is_none());
        assert_eq!(after_second.tool_calls_since_last_message, 2);
    }

    #[tokio::test]
    async fn agent_message_resets_and_thread_close_clears_tool_tracking() {
        let (runtime, controller, _directory) = test_controller();
        controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::ToolActivity {
                    provider_session_id: "thread-1".to_string(),
                    turn_id: Some("turn-1".to_string()),
                    item: json!({
                        "id": "tool-a",
                        "kind": "commandExecution",
                        "name": "Command A"
                    }),
                    running: true,
                    observed_at: None,
                },
            )
            .await;
        controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::AgentMessageCompleted {
                    provider_session_id: "thread-1".to_string(),
                    turn_id: "turn-1".to_string(),
                    item_id: "message-1".to_string(),
                    text: "Done".to_string(),
                    observed_at: None,
                },
            )
            .await;
        let responded = runtime.get("ses_0000000000001").expect("responded session");
        assert!(responded.current_tool.is_none());
        assert_eq!(responded.tool_calls_since_last_message, 0);

        controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::ToolActivity {
                    provider_session_id: "thread-1".to_string(),
                    turn_id: Some("turn-1".to_string()),
                    item: json!({
                        "id": "tool-b",
                        "kind": "commandExecution",
                        "name": "Command B"
                    }),
                    running: true,
                    observed_at: None,
                },
            )
            .await;
        controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::ThreadClosed {
                    provider_session_id: "thread-1".to_string(),
                },
            )
            .await;
        let closed = runtime.get("ses_0000000000001").expect("closed session");
        assert_eq!(closed.status, "idle");
        assert!(closed.current_tool.is_none());
        assert_eq!(closed.summary.as_deref(), Some("Codex thread closed."));
    }

    #[tokio::test]
    async fn session_error_and_context_compaction_match_realtime_semantics() {
        let (runtime, controller, _directory) = test_controller();
        controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::SessionError {
                    provider_session_id: "thread-1".to_string(),
                    error: "Realtime connection failed".to_string(),
                },
            )
            .await;
        let failed = runtime.get("ses_0000000000001").expect("session error");
        assert_eq!(failed.status, "running");
        assert_eq!(failed.phase, "thinking");
        assert_eq!(failed.error.as_deref(), Some("Realtime connection failed"));

        controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::ContextCompaction {
                    provider_session_id: "thread-1".to_string(),
                    turn_id: "turn-1".to_string(),
                    item_id: "context_compaction:turn-1".to_string(),
                    status: "running".to_string(),
                    observed_at: Some("2026-11-02T00:01:00.000Z".to_string()),
                },
            )
            .await;
        let compacting = runtime.get("ses_0000000000001").expect("compacting turn");
        let compaction = compacting
            .turns
            .as_ref()
            .and_then(|turns| turns.first())
            .and_then(|turn| turn.get("contextCompactions"))
            .and_then(Value::as_array)
            .and_then(|items| items.first())
            .expect("running compaction");
        assert_eq!(
            compaction.get("status").and_then(Value::as_str),
            Some("running")
        );
        assert_eq!(
            compaction.get("startedAt").and_then(Value::as_str),
            Some("2026-11-02T00:01:00.000Z")
        );
        assert_eq!(
            compacting
                .current_tool
                .as_ref()
                .and_then(|tool| tool.get("name"))
                .and_then(Value::as_str),
            Some("Compacting context…")
        );

        controller
            .apply_scoped_provider_event(
                "codex",
                ProviderEvent::ContextCompaction {
                    provider_session_id: "thread-1".to_string(),
                    turn_id: "turn-1".to_string(),
                    item_id: "context_compaction:turn-1".to_string(),
                    status: "completed".to_string(),
                    observed_at: Some("2026-11-02T00:02:00.000Z".to_string()),
                },
            )
            .await;
        let compacted = runtime.get("ses_0000000000001").expect("compacted turn");
        let compactions = compacted
            .turns
            .as_ref()
            .and_then(|turns| turns.first())
            .and_then(|turn| turn.get("contextCompactions"))
            .and_then(Value::as_array)
            .expect("compaction list");
        assert_eq!(compactions.len(), 1);
        assert_eq!(
            compactions[0].get("status").and_then(Value::as_str),
            Some("completed")
        );
        assert_eq!(
            compactions[0].get("completedAt").and_then(Value::as_str),
            Some("2026-11-02T00:02:00.000Z")
        );
        assert_eq!(
            compacted
                .current_tool
                .as_ref()
                .and_then(|tool| tool.get("name"))
                .and_then(Value::as_str),
            Some("Context compacted")
        );
    }

    async fn run_acp_prompt(
        provider: &crate::AcpSessionProvider,
        session: &AiSession,
        message: &str,
    ) -> Vec<AiSessionTimelineItem> {
        run_acp_prompt_with_permission(provider, session, message, None).await
    }

    async fn run_acp_prompt_with_permission(
        provider: &crate::AcpSessionProvider,
        session: &AiSession,
        message: &str,
        permission_mode: Option<AiSessionPermissionMode>,
    ) -> Vec<AiSessionTimelineItem> {
        let mut events = provider.subscribe_events().unwrap();
        let action = provider
            .start_message(
                session,
                ProviderMessage {
                    message: message.into(),
                    attachments: Vec::new(),
                    references: Vec::new(),
                    permission_mode,
                    message_id: None,
                    user_message_attachments: Vec::new(),
                    story_agent_tools: None,
                },
            )
            .await
            .unwrap();
        provider.message_acknowledged(session, &action, true);
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            loop {
                if let ProviderEvent::TurnCompleted { status, .. } = events.recv().await.unwrap() {
                    assert_eq!(status.as_deref(), Some("completed"));
                    break;
                }
            }
        })
        .await
        .unwrap();
        provider.timeline(session).await.unwrap().items
    }

    #[tokio::test]
    async fn acp_model_selection_applies_stable_legacy_and_namespaced_options() {
        use crate::{AcpLaunch, AcpSessionProvider};

        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../..")
            .canonicalize()
            .unwrap();
        let fixture = root.join("test/fixtures/fake-acp-agent.mjs");
        for (agent, mode, first, second) in [
            (
                "commandcode",
                "commandcode",
                "task-handoff-demo/model-b",
                "task-handoff-demo/model-a",
            ),
            ("gemini", "legacy-models", "model-b", "model-a"),
            (
                "dsh",
                "dsh-json",
                "[\"task-handoff-demo\",\"model-b\"]",
                "[\"task-handoff-demo\",\"model-a\"]",
            ),
        ] {
            let directory = tempfile::tempdir().unwrap();
            let timeline_store =
                crate::AiSessionTimelineStore::from_directory(directory.path().join("timeline"));
            let fixture = fixture.clone();
            let mode = mode.to_string();
            let provider = AcpSessionProvider::new(
                agent,
                move |_input| {
                    Ok(AcpLaunch {
                        executable: PathBuf::from("node"),
                        args: vec![fixture.to_string_lossy().into_owned(), mode.clone()],
                        env: BTreeMap::from([("PATH".into(), std::env::var("PATH").unwrap())]),
                        cleanup_dir: None,
                        session_home: None,
                    })
                },
                timeline_store,
                true,
            );
            let selection = |name: &str| {
                AiSessionModelSelection::entity("demo", format!("Model {name}"), Some(name.into()))
            };
            let created = provider
                .create_session(ProviderCreateInput {
                    cwd: root.clone(),
                    runtime_workspace_roots: Vec::new(),
                    permission_mode: None,
                    model_selection: Some(selection("model-b")),
                    reasoning_effort: None,
                    story_agent_tools: None,
                    appended_prompt: None,
                })
                .await
                .unwrap();
            assert_eq!(created.model_selection.unwrap().upstream_name(), "model-b");
            let mut session = test_session();
            session.agent = agent.into();
            session.provider_session_id = Some(created.provider_session_id);
            session.cwd = Some(created.cwd.to_string_lossy().into_owned());
            session.status = "idle".into();
            let items = run_acp_prompt(&provider, &session, "selected-model").await;
            assert!(items.iter().any(|item| matches!(
                item,
                AiSessionTimelineItem::AiMessage { text, .. } if text == first
            )));
            provider
                .update_model_selection(&session, &selection("model-a"))
                .await
                .unwrap();
            let items = run_acp_prompt(&provider, &session, "selected-model").await;
            assert!(items.iter().any(|item| matches!(
                item,
                AiSessionTimelineItem::AiMessage { text, .. } if text == second
            )));
            provider.close().await;
        }
    }

    #[tokio::test]
    async fn acp_gemini_selects_configured_models_without_cross_entity_switching() {
        use crate::{AcpLaunch, AcpSessionProvider};

        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../..")
            .canonicalize()
            .unwrap();
        let fixture = root.join("test/fixtures/fake-acp-agent.mjs");
        let directory = tempfile::tempdir().unwrap();
        let timeline_store =
            crate::AiSessionTimelineStore::from_directory(directory.path().join("timeline"));
        let provider = AcpSessionProvider::new(
            "gemini",
            move |_input| {
                Ok(AcpLaunch {
                    executable: PathBuf::from("node"),
                    args: vec![
                        fixture.to_string_lossy().into_owned(),
                        "legacy-unlisted-model".into(),
                    ],
                    env: BTreeMap::from([("PATH".into(), std::env::var("PATH").unwrap())]),
                    cleanup_dir: None,
                    session_home: None,
                })
            },
            timeline_store,
            true,
        );
        let selection = |entity: &str, name: &str| {
            AiSessionModelSelection::entity(entity, format!("Model {name}"), Some(name.into()))
        };
        let created = provider
            .create_session(ProviderCreateInput {
                cwd: root,
                runtime_workspace_roots: Vec::new(),
                permission_mode: None,
                model_selection: Some(selection("demo", "model-a")),
                reasoning_effort: None,
                story_agent_tools: None,
                appended_prompt: None,
            })
            .await
            .unwrap();
        let mut session = test_session();
        session.agent = "gemini".into();
        session.provider_session_id = Some(created.provider_session_id);
        session.cwd = Some(created.cwd.to_string_lossy().into_owned());
        session.status = "idle".into();
        let items = run_acp_prompt(&provider, &session, "selected-model").await;
        assert!(items.iter().any(|item| matches!(
            item,
            AiSessionTimelineItem::AiMessage { text, .. } if text == "model-a"
        )));

        let error = provider
            .update_model_selection(&session, &selection("other", "model-b"))
            .await
            .unwrap_err();
        assert_eq!(error.code, "AI_SESSION_MODEL_SELECTION_UNSUPPORTED");
        provider
            .update_model_selection(&session, &selection("demo", "model-b"))
            .await
            .unwrap();
        let items = run_acp_prompt(&provider, &session, "selected-model").await;
        assert!(items.iter().any(|item| matches!(
            item,
            AiSessionTimelineItem::AiMessage { text, .. } if text == "model-b"
        )));
        provider.close().await;
    }

    #[tokio::test]
    async fn acp_reasoning_effort_switches_thought_level_option() {
        use crate::{AcpLaunch, AcpSessionProvider};

        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../..")
            .canonicalize()
            .unwrap();
        let fixture = root.join("test/fixtures/fake-acp-agent.mjs");
        let directory = tempfile::tempdir().unwrap();
        let timeline_store =
            crate::AiSessionTimelineStore::from_directory(directory.path().join("timeline"));
        let provider = AcpSessionProvider::new(
            "commandcode",
            move |_input| {
                Ok(AcpLaunch {
                    executable: PathBuf::from("node"),
                    args: vec![fixture.to_string_lossy().into_owned(), "commandcode".into()],
                    env: BTreeMap::from([("PATH".into(), std::env::var("PATH").unwrap())]),
                    cleanup_dir: None,
                    session_home: None,
                })
            },
            timeline_store,
            true,
        );
        let created = provider
            .create_session(ProviderCreateInput {
                cwd: root,
                runtime_workspace_roots: Vec::new(),
                permission_mode: None,
                model_selection: Some(AiSessionModelSelection::entity(
                    "demo",
                    "Model A",
                    Some("model-a".into()),
                )),
                reasoning_effort: Some("high".into()),
                story_agent_tools: None,
                appended_prompt: None,
            })
            .await
            .unwrap();
        assert_eq!(created.reasoning_effort.as_deref(), Some("high"));
        let mut session = test_session();
        session.agent = "commandcode".into();
        session.provider_session_id = Some(created.provider_session_id);
        session.cwd = Some(created.cwd.to_string_lossy().into_owned());
        session.status = "idle".into();
        let items = run_acp_prompt(&provider, &session, "selected-effort").await;
        assert!(items.iter().any(|item| matches!(
            item,
            AiSessionTimelineItem::AiMessage { text, .. } if text == "high"
        )));
        provider
            .update_reasoning_effort(&session, "low")
            .await
            .unwrap();
        let items = run_acp_prompt(&provider, &session, "selected-effort").await;
        assert!(items.iter().any(|item| matches!(
            item,
            AiSessionTimelineItem::AiMessage { text, .. } if text == "low"
        )));
        provider.close().await;
    }

    #[tokio::test]
    async fn acp_keeps_empty_provider_default_reasoning_after_model_selection() {
        use crate::{AcpLaunch, AcpSessionProvider};

        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../..")
            .canonicalize()
            .unwrap();
        let fixture = root.join("test/fixtures/fake-acp-agent.mjs");
        let directory = tempfile::tempdir().unwrap();
        let timeline_store =
            crate::AiSessionTimelineStore::from_directory(directory.path().join("timeline"));
        let provider = AcpSessionProvider::new(
            "dsh",
            move |_input| {
                Ok(AcpLaunch {
                    executable: PathBuf::from("node"),
                    args: vec![
                        fixture.to_string_lossy().into_owned(),
                        "dsh-empty-effort-current".into(),
                    ],
                    env: BTreeMap::from([("PATH".into(), std::env::var("PATH").unwrap())]),
                    cleanup_dir: None,
                    session_home: None,
                })
            },
            timeline_store,
            true,
        );
        let created = provider
            .create_session(ProviderCreateInput {
                cwd: root,
                runtime_workspace_roots: Vec::new(),
                permission_mode: None,
                model_selection: Some(AiSessionModelSelection::entity(
                    "demo",
                    "Model B",
                    Some("model-b".into()),
                )),
                reasoning_effort: Some("high".into()),
                story_agent_tools: None,
                appended_prompt: None,
            })
            .await
            .unwrap();
        assert_eq!(created.reasoning_effort.as_deref(), Some("high"));
        let mut session = test_session();
        session.agent = "dsh".into();
        session.provider_session_id = Some(created.provider_session_id);
        session.cwd = Some(created.cwd.to_string_lossy().into_owned());
        session.status = "idle".into();
        let items = run_acp_prompt(&provider, &session, "selected-effort").await;
        assert!(items.iter().any(|item| matches!(
            item,
            AiSessionTimelineItem::AiMessage { text, .. } if text == "high"
        )));
        provider.close().await;
    }

    #[tokio::test]
    async fn acp_permission_modes_follow_negotiated_agent_modes() {
        use crate::{AcpLaunch, AcpSessionProvider};

        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../..")
            .canonicalize()
            .unwrap();
        let fixture = root.join("test/fixtures/fake-acp-agent.mjs");
        for (agent, fixture_mode, initial, initial_mode, next, next_mode) in [
            (
                "gemini",
                "gemini-modes",
                AiSessionPermissionMode::AutoReview,
                "autoEdit",
                AiSessionPermissionMode::FullAccess,
                "yolo",
            ),
            (
                "commandcode",
                "commandcode-modes",
                AiSessionPermissionMode::FullAccess,
                "bypass",
                AiSessionPermissionMode::AutoReview,
                "auto-accept",
            ),
        ] {
            let directory = tempfile::tempdir().unwrap();
            let timeline_store =
                crate::AiSessionTimelineStore::from_directory(directory.path().join("timeline"));
            let fixture = fixture.clone();
            let fixture_mode = fixture_mode.to_string();
            let provider = AcpSessionProvider::new(
                agent,
                move |_input| {
                    Ok(AcpLaunch {
                        executable: PathBuf::from("node"),
                        args: vec![fixture.to_string_lossy().into_owned(), fixture_mode.clone()],
                        env: BTreeMap::from([("PATH".into(), std::env::var("PATH").unwrap())]),
                        cleanup_dir: None,
                        session_home: None,
                    })
                },
                timeline_store,
                true,
            );
            assert_eq!(
                provider.capability().permission_modes,
                vec![
                    "ask".to_string(),
                    "auto-review".to_string(),
                    "full-access".to_string()
                ]
            );
            let created = provider
                .create_session(ProviderCreateInput {
                    cwd: root.clone(),
                    runtime_workspace_roots: Vec::new(),
                    permission_mode: Some(initial),
                    model_selection: None,
                    reasoning_effort: None,
                    story_agent_tools: None,
                    appended_prompt: None,
                })
                .await
                .unwrap();
            let mut session = test_session();
            session.agent = agent.into();
            session.provider_session_id = Some(created.provider_session_id);
            session.cwd = Some(created.cwd.to_string_lossy().into_owned());
            session.status = "idle".into();
            let items = run_acp_prompt(&provider, &session, "selected-mode").await;
            assert!(items.iter().any(|item| matches!(
                item,
                AiSessionTimelineItem::AiMessage { text, .. } if text == initial_mode
            )));
            let items =
                run_acp_prompt_with_permission(&provider, &session, "selected-mode", Some(next))
                    .await;
            assert!(items.iter().any(|item| matches!(
                item,
                AiSessionTimelineItem::AiMessage { text, .. } if text == next_mode
            )));
            let items = run_acp_prompt_with_permission(
                &provider,
                &session,
                "selected-mode",
                Some(AiSessionPermissionMode::Ask),
            )
            .await;
            assert!(items.iter().any(|item| matches!(
                item,
                AiSessionTimelineItem::AiMessage { text, .. } if text == "default"
            )));
            provider.close().await;
        }

        let directory = tempfile::tempdir().unwrap();
        let timeline_store =
            crate::AiSessionTimelineStore::from_directory(directory.path().join("timeline"));
        let dsh = AcpSessionProvider::new(
            "dsh",
            move |_input| {
                Ok(AcpLaunch {
                    executable: PathBuf::from("node"),
                    args: vec![fixture.to_string_lossy().into_owned(), "dsh-json".into()],
                    env: BTreeMap::from([("PATH".into(), std::env::var("PATH").unwrap())]),
                    cleanup_dir: None,
                    session_home: None,
                })
            },
            timeline_store,
            true,
        );
        assert!(dsh.capability().permission_modes.is_empty());
        let error = dsh
            .create_session(ProviderCreateInput {
                cwd: root.clone(),
                runtime_workspace_roots: Vec::new(),
                permission_mode: Some(AiSessionPermissionMode::Ask),
                model_selection: None,
                reasoning_effort: None,
                story_agent_tools: None,
                appended_prompt: None,
            })
            .await
            .unwrap_err();
        assert_eq!(error.code, "AI_SESSION_PERMISSION_MODE_UNAVAILABLE");
        dsh.close().await;
    }

    #[tokio::test]
    async fn acp_rejects_setting_changes_during_an_active_turn() {
        use crate::{AcpLaunch, AcpSessionProvider};

        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../..")
            .canonicalize()
            .unwrap();
        let fixture = root.join("test/fixtures/fake-acp-agent.mjs");
        let directory = tempfile::tempdir().unwrap();
        let timeline_store =
            crate::AiSessionTimelineStore::from_directory(directory.path().join("timeline"));
        let provider = AcpSessionProvider::new(
            "commandcode",
            move |_input| {
                Ok(AcpLaunch {
                    executable: PathBuf::from("node"),
                    args: vec![fixture.to_string_lossy().into_owned(), "commandcode".into()],
                    env: BTreeMap::from([("PATH".into(), std::env::var("PATH").unwrap())]),
                    cleanup_dir: None,
                    session_home: None,
                })
            },
            timeline_store,
            true,
        );
        let created = provider
            .create_session(ProviderCreateInput {
                cwd: root,
                runtime_workspace_roots: Vec::new(),
                permission_mode: None,
                model_selection: Some(AiSessionModelSelection::entity(
                    "demo",
                    "Model A",
                    Some("model-a".into()),
                )),
                reasoning_effort: None,
                story_agent_tools: None,
                appended_prompt: None,
            })
            .await
            .unwrap();
        let mut session = test_session();
        session.agent = "commandcode".into();
        session.provider_session_id = Some(created.provider_session_id);
        session.cwd = Some(created.cwd.to_string_lossy().into_owned());
        session.status = "idle".into();
        let mut events = provider.subscribe_events().unwrap();
        let action = provider
            .start_message(
                &session,
                ProviderMessage {
                    message: "approval".into(),
                    attachments: Vec::new(),
                    references: Vec::new(),
                    permission_mode: None,
                    message_id: None,
                    user_message_attachments: Vec::new(),
                    story_agent_tools: None,
                },
            )
            .await
            .unwrap();
        provider.message_acknowledged(&session, &action, true);
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            loop {
                if matches!(
                    events.recv().await.unwrap(),
                    ProviderEvent::ApprovalRequested { .. }
                ) {
                    break;
                }
            }
        })
        .await
        .unwrap();
        let error = provider
            .update_model_selection(
                &session,
                &AiSessionModelSelection::entity("demo", "Model B", Some("model-b".into())),
            )
            .await
            .unwrap_err();
        assert_eq!(error.code, "AI_SESSION_MODEL_SELECTION_CONFLICT");
        provider.interrupt(&session).await.unwrap();
        provider.close().await;
    }
}

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::EmbeddedBrowserPageHost;

fn is_false(value: &bool) -> bool {
    !*value
}

pub const AI_SESSION_SNAPSHOT_LIMIT: usize = 150;
pub const AI_SESSION_HISTORY_DEFAULT_LIMIT: usize = 50;
pub const AI_SESSION_HISTORY_MAX_LIMIT: usize = 500;
pub const AI_SESSION_HISTORY_MAX_ITEMS: usize = 10_000;
pub const AI_SESSION_NEXT_INPUT_SUGGESTION_MAX_CHARS: usize = 160;
pub const AI_SESSION_NEXT_INPUT_SUGGESTION_ERROR_MAX_CHARS: usize = 1000;
pub const AI_SESSION_SENDER_CONTROL_PLANE_HEADER: &str =
    "x-task-handoff-ai-session-sender-control-plane-id";
pub const AI_SESSION_RESOURCE_MENTION_MAX_CANDIDATES: usize = 100;
pub const AI_SESSION_RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH: usize = 1000;
pub const AI_SESSION_RESOURCE_MENTION_SUMMARY_MAX_LENGTH: usize = 1000;
pub const AI_SESSION_BROWSER_TARGET_MENTION_MAX_CANDIDATES: usize = 100;
pub const AI_SESSION_BROWSER_TARGET_MENTION_DESCRIPTION_MAX_LENGTH: usize = 1000;
pub const AI_SESSION_TERMINAL_SNAPSHOT_DEFAULT_TAIL_LINES: usize = 200;
pub const AI_SESSION_TERMINAL_SNAPSHOT_MAX_TAIL_LINES: usize = 2000;
pub const AI_SESSION_TERMINAL_SNAPSHOT_MAX_BYTES: usize = 256 * 1024;
pub const AI_SESSION_SIDE_CHAT_MAX_ITEMS: usize = 50;
pub const AI_SESSION_MESSAGE_TRIGGER_NAME_MAX_LENGTH: usize = 160;
pub const AI_SESSION_MESSAGE_TRIGGER_EVENT_SUMMARY_MAX_LENGTH: usize = 1000;
pub const AI_SESSION_BUILTIN_PROVIDERS: &[&str] = &["openai"];

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AiSessionBuiltinProvider {
    OpenAi,
}

impl AiSessionBuiltinProvider {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::OpenAi => "openai",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        AI_SESSION_BUILTIN_PROVIDERS
            .iter()
            .position(|candidate| *candidate == value)
            .map(|_| Self::OpenAi)
    }

    pub const fn bit(self) -> u8 {
        match self {
            Self::OpenAi => 1,
        }
    }
}

/// Normalize additive built-in provider negotiation data. Unknown or malformed
/// entries close only that built-in source and never affect entity selections.
pub fn normalize_ai_session_builtin_providers(
    value: Option<&Value>,
) -> Vec<AiSessionBuiltinProvider> {
    let entries: Vec<&str> = match value {
        Some(Value::String(value)) => value.split(',').collect(),
        Some(Value::Array(values)) => values.iter().filter_map(Value::as_str).collect(),
        _ => Vec::new(),
    };
    let mut providers = Vec::new();
    for entry in entries {
        let Some(provider) = AiSessionBuiltinProvider::parse(entry.trim()) else {
            continue;
        };
        if !providers.contains(&provider) && providers.len() < 4 {
            providers.push(provider);
        }
    }
    providers
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AiSessionBuiltinProviderSet(u8);

impl AiSessionBuiltinProviderSet {
    pub fn insert(&mut self, provider: AiSessionBuiltinProvider) {
        self.0 |= provider.bit();
    }

    pub fn contains(self, provider: AiSessionBuiltinProvider) -> bool {
        self.0 & provider.bit() != 0
    }

    pub fn from_providers(providers: impl IntoIterator<Item = AiSessionBuiltinProvider>) -> Self {
        let mut set = Self::default();
        for provider in providers {
            set.insert(provider);
        }
        set
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum AiSessionMessageTriggerSourceType {
    Manual,
    Schedule,
    FileChange,
    AiSession,
    Script,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionMessageTrigger {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trigger_id: Option<String>,
    pub source_type: AiSessionMessageTriggerSourceType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event_summary: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionCounters {
    pub tool_calls: u64,
    pub edits: u64,
    pub approvals: u64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AiSessionGoalStatus {
    Active,
    Paused,
    Blocked,
    UsageLimited,
    BudgetLimited,
    Complete,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionGoal {
    pub objective: String,
    pub status: AiSessionGoalStatus,
    pub token_budget: Option<i64>,
    pub tokens_used: i64,
    pub time_used_seconds: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionQueue {
    pub revision: u64,
    pub pending_count: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paused: Option<bool>,
    pub items: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionNextInputSuggestion {
    pub text: String,
    pub turn_id: String,
    pub generated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionNextInputSuggestionError {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    pub message: String,
    pub turn_id: String,
    pub generated_at: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum AiSessionTagColor {
    Red,
    Orange,
    Yellow,
    Green,
    Purple,
    Gray,
}

pub fn normalize_ai_session_color_tags(value: Option<&Value>) -> Option<Vec<AiSessionTagColor>> {
    let mut colors: Vec<AiSessionTagColor> = value?
        .as_array()?
        .iter()
        .filter_map(|entry| serde_json::from_value(entry.clone()).ok())
        .collect();
    colors.sort_unstable();
    colors.dedup();
    Some(colors)
}

pub fn deserialize_ai_session_color_tags<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Vec<AiSessionTagColor>>, D::Error> {
    Value::deserialize(deserializer).map(|value| normalize_ai_session_color_tags(Some(&value)))
}

#[derive(Debug, Deserialize)]
pub struct AiSessionSetColorTagInput {
    pub selected: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AiSessionColorTagDisposition {
    Updated,
    Unchanged,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionSetColorTagResult {
    pub session_id: String,
    pub disposition: AiSessionColorTagDisposition,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionSetPinnedInput {
    pub pinned: bool,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AiSessionPinDisposition {
    Updated,
    Unchanged,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionSetPinnedResult {
    pub session_id: String,
    pub disposition: AiSessionPinDisposition,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionSummary {
    pub id: String,
    pub agent: String,
    #[serde(default = "default_creation_source")]
    pub creation_source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lineage: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_meta: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_selection: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub story_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_binding_keys: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actions: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_turn_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_ai_session_color_tags",
        skip_serializing_if = "Option::is_none"
    )]
    pub color_tags: Option<Vec<AiSessionTagColor>>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub pinned: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd_folder_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_prompt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail_revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turns_revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_turn_ref: Option<AiSessionLatestTurnRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_user_message_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turns: Option<Vec<Value>>,
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default = "default_phase")]
    pub phase: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_message_item_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_tool: Option<Value>,
    #[serde(default)]
    pub tool_calls_since_last_message: u64,
    #[serde(default)]
    pub sub_agents: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub goal: Option<AiSessionGoal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sub_agent_count: Option<u64>,
    pub started_at: String,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    pub queue: AiSessionQueue,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_input_suggestion: Option<AiSessionNextInputSuggestion>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_input_suggestion_error: Option<AiSessionNextInputSuggestionError>,
    #[serde(default)]
    pub unread: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionLatestTurnRef {
    pub id: String,
    pub body_revision: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionsSnapshot {
    pub running_count: u64,
    pub waiting_count: u64,
    pub stale_count: u64,
    pub sessions: Vec<AiSessionSummary>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionsState {
    pub stream_id: String,
    pub revision: u64,
    pub last_event_at: String,
    pub snapshot: AiSessionsSnapshot,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionHistoryItem {
    pub id: String,
    pub agent: String,
    pub creation_source: String,
    pub provider_session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lineage: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_selection: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub story_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_ai_session_color_tags",
        skip_serializing_if = "Option::is_none"
    )]
    pub color_tags: Option<Vec<AiSessionTagColor>>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_message: Option<String>,
    pub cwd: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd_folder_id: Option<String>,
    pub last_active_at: String,
    pub archived_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionHistoryIndex {
    #[serde(default = "default_history_schema_version")]
    pub schema_version: u8,
    #[serde(default)]
    pub items: Vec<AiSessionHistoryItem>,
}

impl Default for AiSessionHistoryIndex {
    fn default() -> Self {
        Self {
            schema_version: 1,
            items: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionHistoryList {
    pub items: Vec<AiSessionHistoryItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionHistoryDetail {
    pub item: AiSessionHistoryItem,
    pub turns: Vec<Value>,
}

/// Ephemeral side chats are the only side-chat mode in this protocol version.
/// Keeping a capability object rather than a bare boolean allows additive modes
/// without making older readers interpret this as a persistent-chat capability.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionSideChatCapabilities {
    #[serde(default)]
    pub ephemeral: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionSideChatCreateInput {
    pub client_request_id: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum AiSessionSideChatDisposition {
    Created,
    AlreadyCreated,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionSideChatCreateResult {
    pub disposition: AiSessionSideChatDisposition,
    pub ai_session_id: String,
    pub provider_session_id: String,
    pub parent_ai_session_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionSideChatSummary {
    pub ai_session_id: String,
    pub provider_session_id: String,
    pub parent_ai_session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub status: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionSideChatList {
    pub items: Vec<AiSessionSideChatSummary>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum AiSessionSideChatDeleteDisposition {
    Deleted,
    AlreadyDeleted,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionSideChatDeleteResult {
    pub disposition: AiSessionSideChatDeleteDisposition,
    pub ai_session_id: String,
    pub parent_ai_session_id: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AiSessionSideChatErrorCode {
    AiSessionSideChatUnsupported,
    AiSessionSideChatParentInvalid,
    AiSessionSideChatNotFound,
    AiSessionSideChatIdempotencyConflict,
    AiSessionSideChatProviderUnavailable,
    AiSessionSideChatBoundaryFailed,
    AiSessionSideChatProjectionFailed,
    AiSessionSideChatDeleteFailed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionSideChatError {
    pub code: AiSessionSideChatErrorCode,
    pub message: String,
    #[serde(default)]
    pub retryable: bool,
}

fn lineage_kind(lineage: Option<&Value>) -> Option<&str> {
    lineage?.get("kind")?.as_str()
}

fn has_subagent_lineage(lineage: Option<&Value>) -> bool {
    lineage_kind(lineage) == Some("subagent")
}

fn has_side_chat_lineage(lineage: Option<&Value>) -> bool {
    lineage_kind(lineage) == Some("side-chat")
}

pub fn is_ai_session_side_chat_lineage(lineage: Option<&Value>) -> bool {
    has_side_chat_lineage(lineage)
}

pub fn ai_session_side_chat_parent_provider_session_id(lineage: Option<&Value>) -> Option<&str> {
    if !has_side_chat_lineage(lineage) {
        return None;
    }
    lineage?
        .get("parentProviderSessionId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

pub fn is_ai_session_root_lineage(lineage: Option<&Value>) -> bool {
    !matches!(lineage_kind(lineage), Some("subagent" | "side-chat"))
}

/// Sanitize lineage read from another version before applying the strict current
/// shape. Unknown additive fields are ignored; an invalid parent or an
/// unsupported relationship drops the relation without failing the session.
pub fn normalize_ai_session_lineage(value: Option<&Value>) -> Option<Value> {
    let record = value?.as_object()?;
    let kind = match record.get("kind").and_then(Value::as_str) {
        Some(kind @ ("fork" | "subagent" | "side-chat")) => kind,
        _ => return None,
    };
    let parent = record
        .get("parentProviderSessionId")
        .and_then(Value::as_str)?
        .trim();
    if parent.is_empty() || parent.chars().count() > 240 {
        return None;
    }
    let mut lineage = serde_json::Map::new();
    lineage.insert("kind".to_string(), Value::String(kind.to_string()));
    lineage.insert(
        "parentProviderSessionId".to_string(),
        Value::String(parent.to_string()),
    );
    if kind == "fork" {
        if let Some(through_turn_id) = record.get("throughTurnId") {
            let through_turn_id = through_turn_id.as_str()?.trim();
            if through_turn_id.is_empty() || through_turn_id.chars().count() > 240 {
                return None;
            }
            lineage.insert(
                "throughTurnId".to_string(),
                Value::String(through_turn_id.to_string()),
            );
        }
    }
    Some(Value::Object(lineage))
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AiSessionConsumerProjection {
    pub subagents: bool,
    pub next_input_suggestion: bool,
    pub resource_mentions: bool,
    pub browser_target_mentions: bool,
    pub instance_mentions: bool,
    /// Compatibility for v0.0.67: transient side chats are hidden by default.
    pub side_chats: bool,
    /// Compatibility for v0.0.78: built-in selections are omitted unless the
    /// consumer explicitly opts into the corresponding source.
    pub builtin_providers: AiSessionBuiltinProviderSet,
}

pub fn project_ai_sessions_snapshot_for_consumer(
    mut snapshot: AiSessionsSnapshot,
    consumer: AiSessionConsumerProjection,
) -> AiSessionsSnapshot {
    if !consumer.side_chats {
        snapshot
            .sessions
            .retain(|session| !has_side_chat_lineage(session.lineage.as_ref()));
    }
    for session in &mut snapshot.sessions {
        for item in &mut session.queue.items {
            project_ai_session_queue_item_sender_provenance(item);
        }
        if !consumer.subagents && has_subagent_lineage(session.lineage.as_ref()) {
            session.lineage = None;
        }
        if !consumer.next_input_suggestion {
            session.next_input_suggestion = None;
            session.next_input_suggestion_error = None;
        }
        if !consumer.resource_mentions
            || !consumer.browser_target_mentions
            || !consumer.instance_mentions
        {
            for item in &mut session.queue.items {
                project_ai_session_queue_item_resource_mentions(
                    item,
                    consumer.resource_mentions,
                    consumer.browser_target_mentions,
                    consumer.instance_mentions,
                );
            }
        }
        if session
            .model_selection
            .as_ref()
            .is_some_and(|selection| !ai_session_model_selection_visible(selection, consumer))
        {
            session.model_selection = None;
        }
    }
    snapshot
}

pub fn project_ai_session_history_item_for_consumer(
    mut item: AiSessionHistoryItem,
    consumer: AiSessionConsumerProjection,
) -> AiSessionHistoryItem {
    if !consumer.subagents && has_subagent_lineage(item.lineage.as_ref()) {
        item.lineage = None;
    }
    if item
        .model_selection
        .as_ref()
        .is_some_and(|selection| !ai_session_model_selection_visible(selection, consumer))
    {
        item.model_selection = None;
    }
    item
}

pub fn project_ai_session_history_list_for_consumer(
    mut list: AiSessionHistoryList,
    consumer: AiSessionConsumerProjection,
) -> AiSessionHistoryList {
    list.items
        .retain(|item| consumer.side_chats || !has_side_chat_lineage(item.lineage.as_ref()));
    list.items = list
        .items
        .into_iter()
        .map(|item| project_ai_session_history_item_for_consumer(item, consumer))
        .collect();
    list
}

fn project_ai_session_summary_value(summary: &mut Value, consumer: AiSessionConsumerProjection) {
    let Some(object) = summary.as_object_mut() else {
        return;
    };
    object.remove("lastMessageControlPlaneId");
    if object
        .get("modelSelection")
        .is_some_and(|selection| !ai_session_model_selection_visible(selection, consumer))
    {
        object.remove("modelSelection");
    }
    if let Some(items) = object
        .get_mut("queue")
        .and_then(|queue| queue.get_mut("items"))
        .and_then(Value::as_array_mut)
    {
        for item in items {
            project_ai_session_queue_item_sender_provenance(item);
        }
    }
    if !consumer.subagents && has_subagent_lineage(object.get("lineage")) {
        object.remove("lineage");
    }
    if !consumer.next_input_suggestion {
        object.remove("nextInputSuggestion");
        object.remove("nextInputSuggestionError");
    }
    if !consumer.resource_mentions
        || !consumer.browser_target_mentions
        || !consumer.instance_mentions
    {
        if let Some(items) = object
            .get_mut("queue")
            .and_then(|queue| queue.get_mut("items"))
            .and_then(Value::as_array_mut)
        {
            for item in items {
                project_ai_session_queue_item_resource_mentions(
                    item,
                    consumer.resource_mentions,
                    consumer.browser_target_mentions,
                    consumer.instance_mentions,
                );
            }
        }
    }
}

fn ai_session_model_selection_visible(
    selection: &Value,
    consumer: AiSessionConsumerProjection,
) -> bool {
    let Some(object) = selection.as_object() else {
        return true;
    };
    let Some(provider_value) = object.get("builtinProvider") else {
        return true;
    };
    provider_value
        .as_str()
        .and_then(AiSessionBuiltinProvider::parse)
        .is_some_and(|provider| consumer.builtin_providers.contains(provider))
}

fn ai_session_model_selection_hidden(
    selection: &Value,
    consumer: AiSessionConsumerProjection,
) -> bool {
    selection.get("builtinProvider").is_some()
        && !ai_session_model_selection_visible(selection, consumer)
}

fn ai_session_summary_has_hidden_model_selection(
    session: &Value,
    consumer: AiSessionConsumerProjection,
) -> bool {
    session
        .get("modelSelection")
        .is_some_and(|selection| ai_session_model_selection_hidden(selection, consumer))
}

fn project_ai_session_queue_item_resource_mentions(
    item: &mut Value,
    include_legacy_resource_mentions: bool,
    include_browser_target_mentions: bool,
    include_instance_mentions: bool,
) {
    let include = |kind: Option<&str>| match kind {
        Some("instance") => include_instance_mentions,
        Some("browser-tab") => include_browser_target_mentions,
        Some("terminal" | "ai-session") => include_legacy_resource_mentions,
        _ => true,
    };
    let Some(record) = item.as_object_mut() else {
        return;
    };
    if let Some(references) = record.get_mut("references").and_then(Value::as_array_mut) {
        references.retain(|reference| include(reference.get("kind").and_then(Value::as_str)));
    }
    let remove_mentions =
        if let Some(mentions) = record.get_mut("mentions").and_then(Value::as_array_mut) {
            mentions.retain(|span| {
                !matches!(
                    span.get("reference")
                        .and_then(|reference| reference.get("kind"))
                        .and_then(Value::as_str),
                    Some(kind) if !include(Some(kind))
                )
            });
            mentions.is_empty()
        } else {
            false
        };
    if remove_mentions {
        record.remove("mentions");
    }
}

fn project_ai_session_queue_item_sender_provenance(item: &mut Value) {
    let Some(object) = item.as_object_mut() else {
        return;
    };
    object.remove("senderControlPlaneId");
}

fn project_ai_session_summary_list_for_consumer(
    sessions: &mut Vec<Value>,
    consumer: AiSessionConsumerProjection,
) {
    if !consumer.side_chats {
        sessions.retain(|session| !has_side_chat_lineage(session.get("lineage")));
    }
    for session in sessions {
        project_ai_session_summary_value(session, consumer);
    }
}

pub fn project_ai_session_stream_event_payload_for_consumer(
    event_type: &str,
    payload: &mut Value,
    consumer: AiSessionConsumerProjection,
) {
    if event_type == "ai-session.removed" {
        return;
    }
    match event_type {
        "ai-session.snapshot" => {
            if let Some(sessions) = payload
                .get_mut("snapshot")
                .and_then(|snapshot| snapshot.get_mut("sessions"))
                .and_then(Value::as_array_mut)
            {
                project_ai_session_summary_list_for_consumer(sessions, consumer);
            }
        }
        "ai-session.patch" => {
            if let Some(upserted) = payload.get_mut("upserted").and_then(Value::as_array_mut) {
                project_ai_session_summary_list_for_consumer(upserted, consumer);
            }
        }
        _ => {}
    }
}

pub struct ProjectedAiSessionStreamEvent {
    pub event_type: String,
    pub payload: Value,
}

/// Compatibility for v0.0.78: an unnegotiated consumer cannot parse a patch
/// carrying a built-in model selection. Replace that patch with the complete
/// authority snapshot for the same revision when it is available instead of
/// dropping a numbered event from the stream.
pub fn project_ai_session_stream_event_for_consumer(
    event_type: &str,
    mut payload: Value,
    consumer: AiSessionConsumerProjection,
    authority_snapshot: Option<&AiSessionsSnapshot>,
) -> ProjectedAiSessionStreamEvent {
    let patch_hides_selection = event_type == "ai-session.patch"
        && payload
            .get("upserted")
            .and_then(Value::as_array)
            .is_some_and(|upserted| {
                upserted
                    .iter()
                    .any(|session| ai_session_summary_has_hidden_model_selection(session, consumer))
            });
    if patch_hides_selection {
        if let Some(authority_snapshot) = authority_snapshot {
            let meta = payload.get("meta").cloned().unwrap_or(Value::Null);
            let snapshot =
                project_ai_sessions_snapshot_for_consumer(authority_snapshot.clone(), consumer);
            return ProjectedAiSessionStreamEvent {
                event_type: "ai-session.snapshot".to_string(),
                payload: json!({ "meta": meta, "snapshot": snapshot }),
            };
        }
    }
    project_ai_session_stream_event_payload_for_consumer(event_type, &mut payload, consumer);
    ProjectedAiSessionStreamEvent {
        event_type: event_type.to_string(),
        payload,
    }
}

fn project_ai_session_delta_with_snapshots(
    delta: &mut Value,
    consumer: AiSessionConsumerProjection,
    snapshots_by_revision: &std::collections::HashMap<u64, AiSessionsSnapshot>,
) {
    let Some(events) = delta.get_mut("events").and_then(Value::as_array_mut) else {
        return;
    };
    for event in events {
        let Some(event_type) = event
            .get("type")
            .and_then(Value::as_str)
            .map(ToString::to_string)
        else {
            continue;
        };
        let Some(payload) = event.get("payload").cloned() else {
            continue;
        };
        let revision = payload["meta"]["revision"].as_u64();
        let authority_snapshot = revision.and_then(|revision| snapshots_by_revision.get(&revision));
        let projected = project_ai_session_stream_event_for_consumer(
            &event_type,
            payload,
            consumer,
            authority_snapshot,
        );
        event["type"] = Value::String(projected.event_type);
        event["payload"] = projected.payload;
    }
}

pub fn project_ai_session_delta_for_consumer(
    delta: &mut Value,
    consumer: AiSessionConsumerProjection,
) {
    project_ai_session_delta_with_snapshots(delta, consumer, &std::collections::HashMap::new());
}

pub fn project_ai_session_delta_for_consumer_with_snapshots(
    delta: &mut Value,
    consumer: AiSessionConsumerProjection,
    snapshots_by_revision: &std::collections::HashMap<u64, AiSessionsSnapshot>,
) {
    project_ai_session_delta_with_snapshots(delta, consumer, snapshots_by_revision);
}

// Skill paths name a file on the target runtime host, which may be POSIX or
// Windows. Accept POSIX absolute paths, drive-letter paths (C:\... or C:/...) and
// UNC shares (\\server\share\...) so a Windows-hosted instance can report and
// consume its own absolute skill locations.
pub fn is_absolute_skill_path(value: &str) -> bool {
    if value.is_empty() || value.contains('\0') {
        return false;
    }
    if value.starts_with('/') {
        return true;
    }
    let bytes = value.as_bytes();
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'/' | b'\\')
    {
        return true;
    }
    let rest = value
        .strip_prefix("\\\\")
        .or_else(|| value.strip_prefix("//"));
    rest.is_some_and(|rest| {
        let mut parts = rest.split(['\\', '/']);
        parts.next().is_some_and(|server| !server.is_empty())
            && parts.next().is_some_and(|share| !share.is_empty())
    })
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum AiSessionMentionKind {
    Plugin,
    Skill,
    File,
    Directory,
    App,
}

impl AiSessionMentionKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Plugin => "plugin",
            Self::Skill => "skill",
            Self::File => "file",
            Self::Directory => "directory",
            Self::App => "app",
        }
    }
}

pub const AI_SESSION_MENTION_DESCRIPTION_MAX_LENGTH: usize = 1000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionMentionCandidate {
    pub kind: AiSessionMentionKind,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum AiSessionMentionDiagnosticCategory {
    Skills,
    Plugins,
    Apps,
    Files,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionMentionDiagnostic {
    pub category: AiSessionMentionDiagnosticCategory,
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionMentionCatalog {
    pub session_id: String,
    pub provider_session_id: String,
    pub cwd: String,
    #[serde(default)]
    pub candidates: Vec<AiSessionMentionCandidate>,
    #[serde(default)]
    pub diagnostics: Vec<AiSessionMentionDiagnostic>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum AiSessionResourceMentionKind {
    #[serde(rename = "terminal")]
    Terminal,
    #[serde(rename = "ai-session")]
    AiSession,
    #[serde(rename = "browser-tab")]
    BrowserTab,
}

impl AiSessionResourceMentionKind {
    pub const fn scheme(self) -> &'static str {
        match self {
            Self::Terminal => "terminal",
            Self::AiSession => "session",
            Self::BrowserTab => "browser-tab",
        }
    }
}

fn valid_resource_id(value: &str) -> bool {
    !value.is_empty()
        && value.chars().count() <= 240
        && !value.chars().any(|character| {
            is_js_whitespace(character) || matches!(character, '/' | '\\' | '?' | '#' | '\0')
        })
}

fn is_js_whitespace(character: char) -> bool {
    matches!(
        character,
        '\t'..='\r'
            | ' '
            | '\u{a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

pub fn parse_ai_session_instance_mention_path(value: &str) -> Option<&str> {
    let id = value.strip_prefix("instance://")?;
    (valid_resource_id(id) && id.chars().count() <= 160).then_some(id)
}

pub fn parse_ai_session_resource_mention_path(kind: &str, value: &str) -> Option<(String, String)> {
    let scheme = match kind {
        "terminal" => "terminal",
        "ai-session" => "session",
        "browser-tab" => "browser-tab",
        _ => return None,
    };
    let remainder = value.strip_prefix(&format!("{scheme}://"))?;
    let mut segments = remainder.split('/');
    let instance_id = segments.next()?;
    let resource_id = segments.next()?;
    if segments.next().is_some()
        || !valid_resource_id(instance_id)
        || instance_id.chars().count() > 160
        || !valid_resource_id(resource_id)
    {
        return None;
    }
    Some((instance_id.to_string(), resource_id.to_string()))
}

pub fn create_ai_session_resource_mention_path(
    kind: AiSessionResourceMentionKind,
    instance_id: &str,
    resource_id: &str,
) -> Option<String> {
    if !valid_resource_id(instance_id)
        || instance_id.chars().count() > 160
        || !valid_resource_id(resource_id)
    {
        return None;
    }
    Some(format!("{}://{instance_id}/{resource_id}", kind.scheme()))
}

pub fn ai_session_resource_mention_matches_instance(
    kind: &str,
    path: &str,
    instance_id: &str,
) -> bool {
    if kind == "instance" {
        return parse_ai_session_instance_mention_path(path) == Some(instance_id);
    }
    parse_ai_session_resource_mention_path(kind, path)
        .is_some_and(|(target_instance_id, _)| target_instance_id == instance_id)
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum AiSessionResourceMentionStatus {
    Created,
    Starting,
    Running,
    Waiting,
    Idle,
    Stopping,
    Stopped,
    Exited,
    Failed,
    Closed,
    Terminated,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionResourceMentionCandidate {
    pub kind: AiSessionResourceMentionKind,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub path: String,
    pub status: AiSessionResourceMentionStatus,
    pub cwd: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionResourceMentionCatalog {
    pub session_id: String,
    pub cwd: String,
    pub query: String,
    #[serde(default)]
    pub candidates: Vec<AiSessionResourceMentionCandidate>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AiSessionBrowserTargetMentionStatus {
    Ready,
    Unavailable,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionBrowserTargetMentionCandidate {
    pub kind: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub path: String,
    pub target_id: String,
    pub url: String,
    pub status: AiSessionBrowserTargetMentionStatus,
    pub page_host: EmbeddedBrowserPageHost,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionBrowserTargetMentionCatalog {
    pub session_id: String,
    pub query: String,
    #[serde(default)]
    pub candidates: Vec<AiSessionBrowserTargetMentionCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionTerminalSnapshotQuery {
    #[serde(default = "default_terminal_snapshot_tail_lines")]
    pub tail: usize,
}

impl Default for AiSessionTerminalSnapshotQuery {
    fn default() -> Self {
        Self {
            tail: default_terminal_snapshot_tail_lines(),
        }
    }
}

fn default_terminal_snapshot_tail_lines() -> usize {
    AI_SESSION_TERMINAL_SNAPSHOT_DEFAULT_TAIL_LINES
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionTerminalSnapshot {
    pub instance_id: String,
    pub app_session_id: String,
    pub title: String,
    pub status: AiSessionResourceMentionStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    pub content: String,
    pub requested_lines: usize,
    pub line_count: usize,
    pub column_count: usize,
    pub byte_count: usize,
    pub truncated: bool,
    pub captured_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionMentionFileSearchInput {
    #[serde(default)]
    pub query: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionMentionFileSearch {
    pub session_id: String,
    pub cwd: String,
    pub query: String,
    pub request_id: String,
    #[serde(default)]
    pub candidates: Vec<AiSessionMentionCandidate>,
    #[serde(default)]
    pub complete: bool,
}

/// File and directory suggestions for creating an AI Session before any
/// session id exists. This stays separate from the session-scoped wire model
/// so creation never depends on a synthetic session.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionCreationMentionFileSearch {
    pub cwd: String,
    pub query: String,
    pub request_id: String,
    #[serde(default)]
    pub candidates: Vec<AiSessionMentionCandidate>,
    #[serde(default)]
    pub complete: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AiSessionCommandName {
    Review,
    Rename,
    Goal,
    Compact,
}

impl AiSessionCommandName {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Review => "review",
            Self::Rename => "rename",
            Self::Goal => "goal",
            Self::Compact => "compact",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionCommandInput {
    pub command: AiSessionCommandName,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_string_reject_null"
    )]
    pub argument: Option<String>,
}

fn deserialize_optional_string_reject_null<'de, D>(
    deserializer: D,
) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    struct OptionalStringVisitor;

    impl<'de> serde::de::Visitor<'de> for OptionalStringVisitor {
        type Value = Option<String>;

        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("a string")
        }

        fn visit_str<E>(self, value: &str) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(Some(value.to_string()))
        }

        fn visit_string<E>(self, value: String) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(Some(value))
        }

        fn visit_none<E>(self) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Err(E::invalid_type(serde::de::Unexpected::Unit, &"a string"))
        }

        fn visit_unit<E>(self) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            self.visit_none()
        }

        fn visit_some<D>(self, deserializer: D) -> Result<Self::Value, D::Error>
        where
            D: serde::Deserializer<'de>,
        {
            String::deserialize(deserializer).map(Some)
        }
    }

    deserializer.deserialize_option(OptionalStringVisitor)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiSessionCommandResult {
    pub command: AiSessionCommandName,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
}

fn default_creation_source() -> String {
    "app-session".to_string()
}

fn default_status() -> String {
    "running".to_string()
}

fn default_phase() -> String {
    "unknown".to_string()
}

fn default_history_schema_version() -> u8 {
    1
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn color_tags_ignore_unknown_reads_and_require_an_explicit_boolean_on_write() {
        let mixed = serde_json::json!(["green", "red", "future", "blue", "green", 42]);
        assert_eq!(
            normalize_ai_session_color_tags(Some(&mixed)),
            Some(vec![AiSessionTagColor::Red, AiSessionTagColor::Green])
        );
        assert_eq!(normalize_ai_session_color_tags(None), None);
        assert!(serde_json::from_value::<AiSessionTagColor>(serde_json::json!("blue")).is_err());
        assert!(serde_json::from_value::<AiSessionTagColor>(serde_json::json!("future")).is_err());
        assert!(serde_json::from_value::<AiSessionSetColorTagInput>(
            serde_json::json!({"selected": "true"})
        )
        .is_err());
        let input = serde_json::from_value::<AiSessionSetColorTagInput>(
            serde_json::json!({"selected": false, "future": true}),
        )
        .unwrap();
        assert!(!input.selected);
    }

    #[test]
    fn pinned_writes_require_a_boolean_and_only_true_is_serialized() {
        let input = serde_json::from_value::<AiSessionSetPinnedInput>(
            serde_json::json!({"pinned": true, "future": "ignored"}),
        )
        .expect("unknown fields are additive");
        assert!(input.pinned);
        assert!(serde_json::from_value::<AiSessionSetPinnedInput>(
            serde_json::json!({"pinned": "true"})
        )
        .is_err());
        let result = AiSessionSetPinnedResult {
            session_id: "ses_0000000000000".to_string(),
            disposition: AiSessionPinDisposition::Updated,
        };
        assert_eq!(
            serde_json::to_value(result).expect("pin result"),
            serde_json::json!({
                "sessionId": "ses_0000000000000",
                "disposition": "updated"
            })
        );
    }

    #[test]
    fn summary_uses_camel_case_and_the_existing_defaults() {
        let summary = AiSessionSummary {
            id: "ses_0000000000000".to_string(),
            agent: "codex".to_string(),
            creation_source: default_creation_source(),
            app_session_id: None,
            app_id: None,
            provider_session_id: Some("thread".to_string()),
            lineage: None,
            provider_meta: None,
            model_selection: None,
            reasoning_effort: None,
            story_id: None,
            app_binding_keys: None,
            actions: None,
            active_turn_id: None,
            title: Some("Test".to_string()),
            color_tags: None,
            pinned: false,
            cwd: Some("/workspace".to_string()),
            cwd_folder_id: None,
            user_prompt: None,
            detail_revision: Some("detail".to_string()),
            turns_revision: Some("turns".to_string()),
            latest_turn_ref: None,
            turn_count: Some(0),
            last_user_message_at: None,
            turns: None,
            status: default_status(),
            phase: default_phase(),
            summary: None,
            last_message: None,
            last_message_item_id: None,
            current_tool: None,
            tool_calls_since_last_message: 0,
            sub_agents: Vec::new(),
            goal: None,
            sub_agent_count: Some(0),
            started_at: "2026-11-02T00:00:00.000Z".to_string(),
            updated_at: "2026-11-02T00:00:00.000Z".to_string(),
            error: None,
            queue: AiSessionQueue::default(),
            unread: false,
            next_input_suggestion: None,
            next_input_suggestion_error: None,
        };
        let value = serde_json::to_value(summary).expect("summary serializes");
        assert_eq!(value["creationSource"], "app-session");
        assert_eq!(value["queue"]["pendingCount"], 0);
        assert!(value.get("appSessionId").is_none());
        assert!(value.get("completedAt").is_none());
        assert!(value.get("counters").is_none());
        assert!(value.get("pinned").is_none());
    }

    #[test]
    fn absolute_skill_paths_accept_posix_drive_letter_and_unc_hosts() {
        for value in [
            "/workspace/.agents/skills/docs/SKILL.md",
            "C:\\Users\\me\\.agents\\skills\\docs\\SKILL.md",
            "C:/Users/me/.agents/skills/docs/SKILL.md",
            "\\\\server\\share\\skills\\docs\\SKILL.md",
            "//server/share/skills/docs/SKILL.md",
        ] {
            assert!(is_absolute_skill_path(value), "{value}");
        }
        for value in [
            "",
            "docs/SKILL.md",
            "C:relative",
            "\\\\server",
            "\\server\\share\\SKILL.md",
            "/workspace/\0",
        ] {
            assert!(!is_absolute_skill_path(value), "{value:?}");
        }
    }

    #[test]
    fn mention_and_command_models_keep_the_node_wire_shape() {
        let catalog: AiSessionMentionCatalog = serde_json::from_value(serde_json::json!({
            "sessionId": "ses_0000000000000",
            "providerSessionId": "thread",
            "cwd": "/workspace",
            "candidates": [{
                "kind": "file",
                "name": "main.rs",
                "path": "src/main.rs"
            }],
            "diagnostics": [{
                "category": "files",
                "code": "CATALOG_QUERY_FAILED",
                "message": "failed"
            }]
        }))
        .expect("catalog");
        assert_eq!(catalog.candidates[0].kind, AiSessionMentionKind::File);
        let creation: AiSessionCreationMentionFileSearch =
            serde_json::from_value(serde_json::json!({
                "cwd": "/workspace",
                "query": "main",
                "requestId": "mention_creation",
                "candidates": [{
                    "kind": "directory",
                    "name": "src",
                    "path": "src"
                }],
                "complete": true
            }))
            .expect("creation search");
        assert_eq!(creation.candidates[0].kind, AiSessionMentionKind::Directory);
        let creation = serde_json::to_value(creation).expect("creation serializes");
        assert_eq!(creation["requestId"], "mention_creation");
        assert!(creation.get("sessionId").is_none());
        let command = serde_json::to_value(AiSessionCommandInput {
            command: AiSessionCommandName::Compact,
            argument: None,
        })
        .expect("command");
        assert_eq!(command, serde_json::json!({ "command": "compact" }));
    }

    #[test]
    fn resource_mentions_keep_canonical_paths_and_node_wire_shapes() {
        assert_eq!(
            create_ai_session_resource_mention_path(
                AiSessionResourceMentionKind::Terminal,
                "ins_0000000000001",
                "app_0000000000001",
            ),
            Some("terminal://ins_0000000000001/app_0000000000001".to_string())
        );
        assert_eq!(
            create_ai_session_resource_mention_path(
                AiSessionResourceMentionKind::AiSession,
                "ins_0000000000001",
                "ses_0000000000001",
            ),
            Some("session://ins_0000000000001/ses_0000000000001".to_string())
        );
        assert_eq!(
            parse_ai_session_resource_mention_path(
                "terminal",
                "terminal://ins_0000000000001/app_0000000000001"
            ),
            Some((
                "ins_0000000000001".to_string(),
                "app_0000000000001".to_string()
            ))
        );
        for path in [
            "terminal://ins_0000000000001",
            "terminal://ins_0000000000001/app_1/extra",
            "terminal://ins_0000000000001/app 1",
            "terminal://ins_0000000000001/app?1",
            "terminal://ins_0000000000001/app#1",
            "terminal://ins_0000000000001/app\\1",
            "terminal://ins_0000000000001/app\u{feff}1",
            "terminal://ins\u{feff}0000000000001/app_1",
            "session://ins_0000000000001/ses_1",
        ] {
            assert_eq!(
                parse_ai_session_resource_mention_path("terminal", path),
                None,
                "{path}"
            );
        }
        assert!(ai_session_resource_mention_matches_instance(
            "ai-session",
            "session://ins_0000000000001/ses_0000000000001",
            "ins_0000000000001"
        ));
        assert!(!ai_session_resource_mention_matches_instance(
            "ai-session",
            "session://ins_0000000000001/ses_0000000000001",
            "ins_0000000000002"
        ));

        let candidate: AiSessionResourceMentionCandidate =
            serde_json::from_value(serde_json::json!({
                "kind": "ai-session",
                "name": "Planner",
                "path": "session://ins_0000000000001/ses_0000000000001",
                "status": "waiting",
                "cwd": "/workspace",
                "summary": "waiting for review"
            }))
            .expect("resource candidate");
        let candidate = serde_json::to_value(candidate).expect("candidate serializes");
        assert_eq!(candidate["kind"], "ai-session");
        assert_eq!(candidate["status"], "waiting");
        assert!(candidate.get("description").is_none());

        let query: AiSessionTerminalSnapshotQuery =
            serde_json::from_value(serde_json::json!({})).expect("default query");
        assert_eq!(query.tail, AI_SESSION_TERMINAL_SNAPSHOT_DEFAULT_TAIL_LINES);
        let snapshot = AiSessionTerminalSnapshot {
            instance_id: "ins_0000000000001".to_string(),
            app_session_id: "app_0000000000001".to_string(),
            title: "Build terminal".to_string(),
            status: AiSessionResourceMentionStatus::Running,
            cwd: Some("/workspace".to_string()),
            content: "one\ntwo".to_string(),
            requested_lines: 200,
            line_count: 2,
            column_count: 80,
            byte_count: 7,
            truncated: false,
            captured_at: "2026-12-03T00:00:00.000Z".to_string(),
        };
        assert_eq!(
            serde_json::to_value(snapshot).expect("snapshot serializes")["appSessionId"],
            "app_0000000000001"
        );
    }

    #[test]
    fn resource_mentions_are_stripped_from_queue_projection_by_default() {
        let mut summary = summary_value("ses_0000000000002", None);
        summary["queue"] = serde_json::json!({
            "revision": 3,
            "pendingCount": 1,
            "items": [{
                "id": "queue_1",
                "message": "@docs @term",
                "references": [
                    { "kind": "skill", "name": "docs", "path": "/workspace/.agents/skills/docs/SKILL.md" },
                    { "kind": "terminal", "name": "Build", "path": "terminal://ins_0000000000001/app_0000000000001" }
                ],
                "mentions": [
                    { "start": 0, "end": 5, "reference": { "kind": "skill", "name": "docs", "path": "/workspace/.agents/skills/docs/SKILL.md" } },
                    { "start": 6, "end": 11, "reference": { "kind": "terminal", "name": "Build", "path": "terminal://ins_0000000000001/app_0000000000001" } }
                ],
                "createdAt": "2026-12-03T00:00:00.000Z",
                "updatedAt": "2026-12-03T00:00:00.000Z"
            }]
        });
        let mut payload = serde_json::json!({
            "meta": { "revision": 2 },
            "snapshot": {
                "runningCount": 1,
                "waitingCount": 0,
                "staleCount": 0,
                "sessions": [summary],
                "updatedAt": "2026-12-03T00:00:00.000Z"
            }
        });
        let retained_payload = payload.clone();
        project_ai_session_stream_event_payload_for_consumer(
            "ai-session.snapshot",
            &mut payload,
            AiSessionConsumerProjection {
                subagents: true,
                next_input_suggestion: true,
                resource_mentions: false,
                browser_target_mentions: false,
                instance_mentions: false,
                side_chats: false,
                builtin_providers: Default::default(),
            },
        );
        let item = &payload["snapshot"]["sessions"][0]["queue"]["items"][0];
        assert_eq!(item["references"].as_array().expect("references").len(), 1);
        assert_eq!(item["references"][0]["kind"], "skill");
        assert_eq!(item["mentions"].as_array().expect("mentions").len(), 1);
        assert_eq!(item["mentions"][0]["reference"]["kind"], "skill");

        let mut retained = retained_payload;
        project_ai_session_stream_event_payload_for_consumer(
            "ai-session.snapshot",
            &mut retained,
            AiSessionConsumerProjection {
                subagents: true,
                next_input_suggestion: true,
                resource_mentions: true,
                browser_target_mentions: false,
                instance_mentions: false,
                side_chats: false,
                builtin_providers: Default::default(),
            },
        );
        let item = &retained["snapshot"]["sessions"][0]["queue"]["items"][0];
        assert_eq!(item["references"].as_array().expect("references").len(), 2);
        assert_eq!(item["references"][1]["kind"], "terminal");
        assert_eq!(item["mentions"].as_array().expect("mentions").len(), 2);
        assert_eq!(item["mentions"][1]["reference"]["kind"], "terminal");
    }

    #[test]
    fn browser_target_paths_are_instance_scoped_and_keep_target_identity() {
        let first = create_ai_session_resource_mention_path(
            AiSessionResourceMentionKind::BrowserTab,
            "ins_0000000000001",
            "tab_0000000000001",
        )
        .expect("browser target path");
        let second = create_ai_session_resource_mention_path(
            AiSessionResourceMentionKind::BrowserTab,
            "ins_0000000000001",
            "tab_0000000000002",
        )
        .expect("second browser target path");
        assert_eq!(first, "browser-tab://ins_0000000000001/tab_0000000000001");
        assert_ne!(first, second);
        assert_eq!(
            parse_ai_session_resource_mention_path("browser-tab", &first),
            Some((
                "ins_0000000000001".to_string(),
                "tab_0000000000001".to_string()
            ))
        );
        for invalid in [
            "browser-tab://ins_0000000000001",
            "browser-tab://ins_0000000000001/tab_1/extra",
            "browser-tab://ins_0000000000001/tab 1",
            "browser-tab://ins_0000000000001/tab\\1",
            "terminal://ins_0000000000001/tab_1",
        ] {
            assert_eq!(
                parse_ai_session_resource_mention_path("browser-tab", invalid),
                None,
                "{invalid}"
            );
        }
    }

    #[test]
    fn browser_target_mentions_require_a_separate_projection_opt_in() {
        let mut summary = summary_value("ses_0000000000002", None);
        summary["queue"] = serde_json::json!({
            "revision": 3,
            "pendingCount": 1,
            "items": [{
                "id": "queue_1",
                "message": "@docs @term @tab",
                "references": [
                    { "kind": "skill", "name": "docs", "path": "/workspace/.agents/skills/docs/SKILL.md" },
                    { "kind": "terminal", "name": "Build", "path": "terminal://ins_0000000000001/app_0000000000001" },
                    { "kind": "browser-tab", "name": "API docs", "path": "browser-tab://ins_0000000000001/tab_0000000000001" }
                ],
                "mentions": [
                    { "start": 0, "end": 5, "reference": { "kind": "skill", "name": "docs", "path": "/workspace/.agents/skills/docs/SKILL.md" } },
                    { "start": 6, "end": 11, "reference": { "kind": "terminal", "name": "Build", "path": "terminal://ins_0000000000001/app_0000000000001" } },
                    { "start": 12, "end": 16, "reference": { "kind": "browser-tab", "name": "API docs", "path": "browser-tab://ins_0000000000001/tab_0000000000001" } }
                ],
                "createdAt": "2026-12-03T00:00:00.000Z",
                "updatedAt": "2026-12-03T00:00:00.000Z"
            }]
        });
        let payload = serde_json::json!({
            "meta": { "revision": 2 },
            "snapshot": {
                "runningCount": 1,
                "waitingCount": 0,
                "staleCount": 0,
                "sessions": [summary],
                "updatedAt": "2026-12-03T00:00:00.000Z"
            }
        });
        let projected = |resource_mentions, browser_target_mentions| {
            let mut value = payload.clone();
            project_ai_session_stream_event_payload_for_consumer(
                "ai-session.snapshot",
                &mut value,
                AiSessionConsumerProjection {
                    subagents: true,
                    next_input_suggestion: true,
                    resource_mentions,
                    browser_target_mentions,
                    instance_mentions: false,
                    side_chats: false,
                    builtin_providers: Default::default(),
                },
            );
            value["snapshot"]["sessions"][0]["queue"]["items"][0].clone()
        };

        let legacy = projected(false, false);
        assert_eq!(
            legacy["references"].as_array().expect("references").len(),
            1
        );
        assert_eq!(legacy["references"][0]["kind"], "skill");

        let resources = projected(true, false);
        assert_eq!(
            resources["references"]
                .as_array()
                .expect("references")
                .len(),
            2
        );
        assert_eq!(resources["references"][1]["kind"], "terminal");

        let browser = projected(false, true);
        assert_eq!(
            browser["references"].as_array().expect("references").len(),
            2
        );
        assert_eq!(browser["references"][1]["kind"], "browser-tab");
        assert_eq!(browser["mentions"][1]["reference"]["kind"], "browser-tab");

        let all = projected(true, true);
        assert_eq!(all["references"].as_array().expect("references").len(), 3);
        assert_eq!(all["mentions"].as_array().expect("mentions").len(), 3);
    }

    fn summary_value(id: &str, lineage: Option<Value>) -> Value {
        serde_json::json!({
            "id": id,
            "agent": "codex",
            "lineage": lineage,
            "lastMessageControlPlaneId": "cpl_private",
            "queue": {
                "revision": 0,
                "pendingCount": 1,
                "items": [{ "id": "queue_1", "senderControlPlaneId": "cpl_private", "mentions": [] }]
            },
            "startedAt": "2026-11-02T00:00:00.000Z",
            "updatedAt": "2026-11-02T00:00:00.000Z"
        })
    }

    fn summary_with_selection(id: &str, title: &str, selection: Option<Value>) -> AiSessionSummary {
        let mut value = json!({
            "id": id,
            "agent": "codex",
            "creationSource": "ai-session",
            "providerSessionId": format!("thread-{id}"),
            "title": title,
            "status": "idle",
            "phase": "unknown",
            "startedAt": "2026-12-22T00:00:00.000Z",
            "updatedAt": "2026-12-22T00:00:00.000Z"
        });
        if let Some(selection) = selection {
            value["modelSelection"] = selection;
        }
        serde_json::from_value(value).expect("summary")
    }

    fn builtin_consumer() -> AiSessionConsumerProjection {
        AiSessionConsumerProjection {
            subagents: true,
            next_input_suggestion: true,
            resource_mentions: true,
            browser_target_mentions: true,
            instance_mentions: true,
            side_chats: true,
            builtin_providers: AiSessionBuiltinProviderSet::from_providers([
                AiSessionBuiltinProvider::OpenAi,
            ]),
        }
    }

    #[test]
    fn hierarchy_projection_flattens_only_subagent_lineage_for_legacy_consumers() {
        let subagent = Some(serde_json::json!({
            "kind": "subagent",
            "parentProviderSessionId": "thread-root"
        }));
        let side_chat = Some(serde_json::json!({
            "kind": "side-chat",
            "parentProviderSessionId": "thread-root"
        }));
        let fork = Some(serde_json::json!({
            "kind": "fork",
            "parentProviderSessionId": "thread-root"
        }));
        let mut child: AiSessionSummary =
            serde_json::from_value(summary_value("ses_child", subagent.clone()))
                .expect("child summary");
        child.next_input_suggestion_error = Some(AiSessionNextInputSuggestionError {
            code: Some("AI_SESSION_NEXT_INPUT_GENERATION_FAILED".to_string()),
            message: "model failed".to_string(),
            turn_id: "turn_1".to_string(),
            generated_at: "2026-11-02T00:00:01.000Z".to_string(),
        });
        let snapshot = AiSessionsSnapshot {
            running_count: 2,
            waiting_count: 0,
            stale_count: 0,
            sessions: vec![
                child,
                serde_json::from_value(summary_value("ses_fork", fork.clone()))
                    .expect("fork summary"),
                serde_json::from_value(summary_value("ses_side", side_chat.clone()))
                    .expect("side summary"),
            ],
            updated_at: "2026-11-02T00:00:00.000Z".to_string(),
        };
        let flat = project_ai_sessions_snapshot_for_consumer(
            snapshot.clone(),
            AiSessionConsumerProjection {
                subagents: false,
                next_input_suggestion: false,
                resource_mentions: false,
                browser_target_mentions: false,
                instance_mentions: false,
                side_chats: false,
                builtin_providers: Default::default(),
            },
        );
        assert!(flat.sessions[0].lineage.is_none());
        assert!(flat.sessions[0].next_input_suggestion_error.is_none());
        assert_eq!(flat.sessions[1].lineage, fork);
        assert_eq!(flat.sessions.len(), 2);
        assert!(flat.sessions.iter().all(|session| session.id != "ses_side"));
        let nested = project_ai_sessions_snapshot_for_consumer(
            snapshot,
            AiSessionConsumerProjection {
                subagents: true,
                next_input_suggestion: true,
                resource_mentions: true,
                browser_target_mentions: false,
                instance_mentions: false,
                side_chats: true,
                builtin_providers: Default::default(),
            },
        );
        assert_eq!(nested.sessions[0].lineage, subagent);
        assert!(nested.sessions[0].next_input_suggestion_error.is_some());
        assert!(nested.sessions[0].queue.items[0]
            .get("senderControlPlaneId")
            .is_none());
        assert_eq!(nested.sessions[2].lineage, side_chat);
        assert!(nested.sessions[0].queue.items[0]
            .get("senderControlPlaneId")
            .is_none());

        let history: AiSessionHistoryItem = serde_json::from_value(serde_json::json!({
            "id": "ses_child",
            "agent": "codex",
            "creationSource": "ai-session",
            "providerSessionId": "thread-child",
            "lineage": subagent,
            "cwd": "/workspace",
            "lastActiveAt": "2026-11-02T00:00:00.000Z",
            "archivedAt": "2026-11-02T00:01:00.000Z"
        }))
        .expect("history item");
        assert!(project_ai_session_history_item_for_consumer(
            history,
            AiSessionConsumerProjection::default()
        )
        .lineage
        .is_none());
    }

    #[test]
    fn stream_and_delta_projection_keeps_connections_flat_by_default() {
        let subagent = Some(serde_json::json!({
            "kind": "subagent",
            "parentProviderSessionId": "thread-root"
        }));
        let mut snapshot_payload = serde_json::json!({
            "meta": { "revision": 2 },
            "snapshot": {
                "runningCount": 1,
                "waitingCount": 0,
                "staleCount": 0,
                "sessions": [summary_value("ses_child", subagent.clone())],
                "updatedAt": "2026-11-02T00:00:00.000Z"
            }
        });
        project_ai_session_stream_event_payload_for_consumer(
            "ai-session.snapshot",
            &mut snapshot_payload,
            AiSessionConsumerProjection {
                subagents: true,
                next_input_suggestion: true,
                resource_mentions: false,
                browser_target_mentions: false,
                instance_mentions: false,
                side_chats: false,
                builtin_providers: Default::default(),
            },
        );
        let projected_session = &snapshot_payload["snapshot"]["sessions"][0];
        assert!(projected_session.get("lineage").is_some());
        assert!(projected_session.get("lastMessageControlPlaneId").is_none());
        assert!(projected_session["queue"]["items"][0]
            .get("senderControlPlaneId")
            .is_none());
        assert!(projected_session["queue"]["items"][0]
            .get("mentions")
            .is_none());

        let mut delta = serde_json::json!({
            "streamId": "stream",
            "instanceId": "instance",
            "sinceRevision": 1,
            "latestRevision": 3,
            "earliestRetainedRevision": 1,
            "syncRequired": false,
            "events": [{
                "type": "ai-session.patch",
                "payload": {
                    "meta": { "revision": 3 },
                    "upserted": [
                        summary_value("ses_child_2", subagent),
                        summary_value("ses_side", Some(serde_json::json!({
                            "kind": "side-chat",
                            "parentProviderSessionId": "thread-root"
                        })))
                    ],
                    "removed": []
                }
            }]
        });
        project_ai_session_delta_for_consumer(
            &mut delta,
            AiSessionConsumerProjection {
                subagents: false,
                next_input_suggestion: false,
                resource_mentions: false,
                browser_target_mentions: false,
                instance_mentions: false,
                side_chats: false,
                builtin_providers: Default::default(),
            },
        );
        let upserted = delta["events"][0]["payload"]["upserted"]
            .as_array()
            .expect("upserted");
        assert_eq!(upserted.len(), 1);
        assert!(upserted[0].get("lineage").is_none());
    }

    #[test]
    fn unnegotiated_patch_with_builtin_selection_is_replaced_by_same_revision_snapshot() {
        let builtin_selection = json!({
            "builtinProvider": "openai",
            "modelName": "shared-model",
            "modelUpstreamName": "shared-upstream"
        });
        let entity_selection = json!({
            "modelEntityId": "mdl_one",
            "modelName": "shared-model",
            "modelUpstreamName": "shared-upstream"
        });
        let builtin =
            summary_with_selection("ses_builtin", "Built-in session", Some(builtin_selection));
        let entity = summary_with_selection(
            "ses_entity",
            "Entity session",
            Some(entity_selection.clone()),
        );
        let authority = AiSessionsSnapshot {
            running_count: 0,
            waiting_count: 0,
            stale_count: 0,
            sessions: vec![builtin.clone(), entity],
            updated_at: "2026-12-22T00:00:00.000Z".to_string(),
        };
        let meta = json!({
            "streamId": "stream",
            "instanceId": "instance",
            "revision": 2,
            "previousRevision": 1,
            "traceId": "trace-2",
            "generatedAt": "2026-12-22T00:00:00.000Z",
            "reason": "provider-event"
        });
        let payload = json!({
            "meta": meta.clone(),
            "upserted": [serde_json::to_value(&builtin).expect("builtin")],
            "removed": []
        });

        let projected = project_ai_session_stream_event_for_consumer(
            "ai-session.patch",
            payload,
            AiSessionConsumerProjection::default(),
            Some(&authority),
        );

        assert_eq!(projected.event_type, "ai-session.snapshot");
        assert_eq!(projected.payload["meta"], meta);
        let sessions = projected.payload["snapshot"]["sessions"]
            .as_array()
            .expect("sessions");
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0]["id"], "ses_builtin");
        assert!(sessions[0].get("modelSelection").is_none());
        assert_eq!(sessions[1]["id"], "ses_entity");
        assert_eq!(sessions[1]["modelSelection"], entity_selection);
    }

    #[test]
    fn unnegotiated_patch_without_authority_snapshot_only_strips_builtin_selection() {
        let builtin_selection = json!({
            "builtinProvider": "openai",
            "modelName": "shared-model",
            "modelUpstreamName": "shared-upstream"
        });
        let builtin =
            summary_with_selection("ses_builtin", "Built-in session", Some(builtin_selection));
        let meta = json!({
            "streamId": "stream",
            "instanceId": "instance",
            "revision": 2,
            "previousRevision": 1,
            "traceId": "trace-2",
            "generatedAt": "2026-12-22T00:00:00.000Z",
            "reason": "provider-event"
        });
        let payload = json!({
            "meta": meta.clone(),
            "upserted": [serde_json::to_value(&builtin).expect("builtin")],
            "removed": []
        });

        let projected = project_ai_session_stream_event_for_consumer(
            "ai-session.patch",
            payload,
            AiSessionConsumerProjection::default(),
            None,
        );

        assert_eq!(projected.event_type, "ai-session.patch");
        assert_eq!(projected.payload["meta"], meta);
        assert!(projected.payload["upserted"][0]
            .get("modelSelection")
            .is_none());
        assert_eq!(
            projected.payload["upserted"][0]["title"],
            "Built-in session"
        );
    }

    #[test]
    fn opted_in_consumer_retains_builtin_patch_and_selection() {
        let builtin = summary_with_selection(
            "ses_builtin",
            "Built-in session",
            Some(json!({
                "builtinProvider": "openai",
                "modelName": "shared-model",
                "modelUpstreamName": "shared-upstream"
            })),
        );
        let authority = AiSessionsSnapshot {
            running_count: 0,
            waiting_count: 0,
            stale_count: 0,
            sessions: vec![builtin.clone()],
            updated_at: "2026-12-22T00:00:00.000Z".to_string(),
        };
        let meta = json!({ "revision": 2, "previousRevision": 1 });
        let payload = json!({
            "meta": meta.clone(),
            "upserted": [serde_json::to_value(&builtin).expect("builtin")],
            "removed": []
        });

        let projected = project_ai_session_stream_event_for_consumer(
            "ai-session.patch",
            payload.clone(),
            builtin_consumer(),
            Some(&authority),
        );

        assert_eq!(projected.event_type, "ai-session.patch");
        assert_eq!(projected.payload, payload);
    }

    #[test]
    fn delta_projection_resolves_authority_snapshot_per_revision() {
        let revision_two = summary_with_selection(
            "ses_builtin",
            "Version 2",
            Some(json!({
                "builtinProvider": "openai",
                "modelName": "shared-model"
            })),
        );
        let revision_three = summary_with_selection(
            "ses_builtin",
            "Version 3",
            Some(json!({
                "builtinProvider": "openai",
                "modelName": "shared-model"
            })),
        );
        let snapshots = HashMap::from([
            (
                2,
                AiSessionsSnapshot {
                    running_count: 0,
                    waiting_count: 0,
                    stale_count: 0,
                    sessions: vec![revision_two.clone()],
                    updated_at: "2026-12-22T00:00:02.000Z".to_string(),
                },
            ),
            (
                3,
                AiSessionsSnapshot {
                    running_count: 0,
                    waiting_count: 0,
                    stale_count: 0,
                    sessions: vec![revision_three.clone()],
                    updated_at: "2026-12-22T00:00:03.000Z".to_string(),
                },
            ),
        ]);
        let delta = json!({
            "streamId": "stream",
            "instanceId": "instance",
            "sinceRevision": 1,
            "latestRevision": 3,
            "earliestRetainedRevision": 1,
            "syncRequired": false,
            "events": [
                {
                    "type": "ai-session.patch",
                    "payload": {
                        "meta": { "revision": 2 },
                        "upserted": [serde_json::to_value(&revision_two).expect("two")],
                        "removed": []
                    }
                },
                {
                    "type": "ai-session.patch",
                    "payload": {
                        "meta": { "revision": 3 },
                        "upserted": [serde_json::to_value(&revision_three).expect("three")],
                        "removed": []
                    }
                }
            ]
        });

        let mut projected = delta.clone();
        project_ai_session_delta_for_consumer_with_snapshots(
            &mut projected,
            AiSessionConsumerProjection::default(),
            &snapshots,
        );
        let events = projected["events"].as_array().expect("events");
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["type"], "ai-session.snapshot");
        assert_eq!(events[0]["payload"]["meta"]["revision"], 2);
        assert_eq!(
            events[0]["payload"]["snapshot"]["sessions"][0]["title"],
            "Version 2"
        );
        assert!(events[0]["payload"]["snapshot"]["sessions"][0]
            .get("modelSelection")
            .is_none());
        assert_eq!(events[1]["type"], "ai-session.snapshot");
        assert_eq!(events[1]["payload"]["meta"]["revision"], 3);
        assert_eq!(
            events[1]["payload"]["snapshot"]["sessions"][0]["title"],
            "Version 3"
        );
        assert!(events[1]["payload"]["snapshot"]["sessions"][0]
            .get("modelSelection")
            .is_none());

        let mut opted_in = delta;
        project_ai_session_delta_for_consumer_with_snapshots(
            &mut opted_in,
            builtin_consumer(),
            &snapshots,
        );
        let opted_events = opted_in["events"].as_array().expect("opted events");
        assert_eq!(opted_events[0]["type"], "ai-session.patch");
        assert_eq!(opted_events[0]["payload"]["meta"]["revision"], 2);
        assert_eq!(opted_events[1]["type"], "ai-session.patch");
        assert_eq!(opted_events[1]["payload"]["meta"]["revision"], 3);
        assert_eq!(
            opted_events[0]["payload"]["upserted"][0]["modelSelection"]["builtinProvider"],
            "openai"
        );
    }

    #[test]
    fn snapshot_and_history_projection_hide_builtin_selection_by_default() {
        let builtin_selection = json!({
            "builtinProvider": "openai",
            "modelName": "shared-model",
            "modelUpstreamName": "shared-upstream"
        });
        let entity_selection = json!({
            "modelEntityId": "mdl_one",
            "modelName": "shared-model",
            "modelUpstreamName": "shared-upstream"
        });
        let authority = AiSessionsSnapshot {
            running_count: 0,
            waiting_count: 0,
            stale_count: 0,
            sessions: vec![
                summary_with_selection(
                    "ses_builtin",
                    "Built-in session",
                    Some(builtin_selection.clone()),
                ),
                summary_with_selection(
                    "ses_entity",
                    "Entity session",
                    Some(entity_selection.clone()),
                ),
            ],
            updated_at: "2026-12-22T00:00:00.000Z".to_string(),
        };

        let compatible =
            project_ai_sessions_snapshot_for_consumer(authority.clone(), Default::default());
        assert!(compatible.sessions[0].model_selection.is_none());
        assert_eq!(
            compatible.sessions[1].model_selection,
            Some(entity_selection)
        );

        let opted_in = project_ai_sessions_snapshot_for_consumer(authority, builtin_consumer());
        assert_eq!(
            opted_in.sessions[0].model_selection,
            Some(builtin_selection.clone())
        );

        let history: AiSessionHistoryItem = serde_json::from_value(json!({
            "id": "ses_builtin",
            "agent": "codex",
            "creationSource": "ai-session",
            "providerSessionId": "thread-ses_builtin",
            "modelSelection": builtin_selection,
            "cwd": "/workspace",
            "lastActiveAt": "2026-12-22T00:00:00.000Z",
            "archivedAt": "2026-12-22T00:00:00.000Z"
        }))
        .expect("history");
        assert!(
            project_ai_session_history_item_for_consumer(history.clone(), Default::default())
                .model_selection
                .is_none()
        );
        assert_eq!(
            project_ai_session_history_item_for_consumer(history, builtin_consumer())
                .model_selection,
            Some(builtin_selection)
        );
    }

    #[test]
    fn side_chat_lineage_and_capabilities_are_additive() {
        let side_chat = serde_json::json!({
            "kind": "side-chat",
            "parentProviderSessionId": "thread-root",
            "mode": "persistent"
        });
        assert_eq!(
            normalize_ai_session_lineage(Some(&side_chat)),
            Some(serde_json::json!({
                "kind": "side-chat",
                "parentProviderSessionId": "thread-root"
            }))
        );
        assert!(is_ai_session_side_chat_lineage(Some(&side_chat)));
        assert_eq!(
            ai_session_side_chat_parent_provider_session_id(Some(&side_chat)),
            Some("thread-root")
        );
        assert!(!is_ai_session_root_lineage(Some(&side_chat)));
        assert_eq!(
            normalize_ai_session_lineage(Some(&serde_json::json!({
                "kind": "fork",
                "parentProviderSessionId": "thread-root",
                "throughTurnId": "turn-1",
                "future": true
            }))),
            Some(serde_json::json!({
                "kind": "fork",
                "parentProviderSessionId": "thread-root",
                "throughTurnId": "turn-1"
            }))
        );

        let input: AiSessionSideChatCreateInput =
            serde_json::from_value(serde_json::json!({ "clientRequestId": "request_side" }))
                .expect("create input");
        assert_eq!(input.client_request_id, "request_side");
        assert!(
            serde_json::from_value::<AiSessionSideChatCreateInput>(serde_json::json!({
                "clientRequestId": "request_side",
                "mode": "ephemeral"
            }))
            .is_err()
        );
        let created = serde_json::to_value(AiSessionSideChatCreateResult {
            disposition: AiSessionSideChatDisposition::AlreadyCreated,
            ai_session_id: "ses_side".to_string(),
            provider_session_id: "thread-side".to_string(),
            parent_ai_session_id: "ses_root".to_string(),
        })
        .expect("created result");
        assert_eq!(created["disposition"], "already-created");
        let deleted = serde_json::to_value(AiSessionSideChatDeleteResult {
            disposition: AiSessionSideChatDeleteDisposition::AlreadyDeleted,
            ai_session_id: "ses_side".to_string(),
            parent_ai_session_id: "ses_root".to_string(),
        })
        .expect("deleted result");
        assert_eq!(deleted["disposition"], "already-deleted");
        assert_eq!(
            serde_json::to_value(AiSessionSideChatError {
                code: AiSessionSideChatErrorCode::AiSessionSideChatUnsupported,
                message: "unsupported".to_string(),
                retryable: false,
            })
            .expect("error"),
            serde_json::json!({
                "code": "AI_SESSION_SIDE_CHAT_UNSUPPORTED",
                "message": "unsupported",
                "retryable": false
            })
        );
    }
}

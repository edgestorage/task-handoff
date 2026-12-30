mod acp;
mod acp_connection;
mod acp_model;
mod acp_timeline;
mod agent_subscription;
mod attachments;
mod claude_control_sock;
mod codex_app_server;
mod codex_subscription;
mod codex_thread_history;
mod history;
mod mention_spans;
mod message_trigger;
mod next_input;
mod opencode;
mod persistence;
mod persistence_settings;
mod provider;
mod provider_snapshot;
mod references;
mod resource_mentions;
mod skill_mentions;
mod timeline;
mod title;
mod workspace_mentions;

pub use acp::{AcpLaunch, AcpSessionHome, AcpSessionProvider};
pub use agent_subscription::{
    AgentSubscriptionAccountDetails, AgentSubscriptionAdapter, AgentSubscriptionLoginInteraction,
    AgentSubscriptionModel, AgentSubscriptionModelPage, AgentSubscriptionNotification,
    AgentSubscriptionState, AgentSubscriptionStatus, AgentSubscriptionUsage,
    AgentSubscriptionUsageWindow,
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chrono::{SecondsFormat, Utc};
use controlled_instance_core::atomic::write_atomic;
use controlled_instance_protocol::{
    ai_session_side_chat_parent_provider_session_id, deserialize_ai_session_color_tags,
    is_ai_session_root_lineage, is_ai_session_side_chat_lineage, AiSessionColorTagDisposition,
    AiSessionCounters, AiSessionGoal, AiSessionHistoryItem, AiSessionLatestTurnRef,
    AiSessionMessageTrigger, AiSessionNextInputSuggestion, AiSessionNextInputSuggestionError,
    AiSessionPinDisposition, AiSessionQueue, AiSessionSetColorTagResult, AiSessionSetPinnedResult,
    AiSessionSummary, AiSessionTagColor, AiSessionsSnapshot, AI_SESSION_SNAPSHOT_LIMIT,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, RwLock,
    },
};
use thiserror::Error;
use uuid::Uuid;

pub use attachments::{
    AiSessionAttachmentContent, AiSessionAttachmentDraftInput, AiSessionAttachmentDraftStreamBegin,
    AiSessionAttachmentDraftStreams, AiSessionAttachmentError,
    AiSessionConversationAttachmentStore, AiSessionMessageAttachmentInput,
    ProviderAttachmentSource, RetainedAiSessionMessageAttachment, StageMessageAttachmentsInput,
    StagedAiSessionMessageAttachments,
};
pub use claude_control_sock::{
    claude_control_socket_path, claude_control_socket_path_from_env, ClaudeControlClient,
    ClaudeControlError, ClaudeControlSockProvider, ClaudeDaemonJob, ClaudeSubscription,
};
pub use codex_app_server::{
    codex_story_mcp_args, CodexAppServerClient, CodexAppServerProvider, CodexAppServerTarget,
    CodexAppServerTargetResolver, CodexThreadSnapshot,
};
pub use codex_thread_history::CodexThreadHistory;
pub use history::{AiSessionHistoryError, AiSessionHistoryRetentionResult, AiSessionHistoryStore};
pub use mention_spans::{
    ai_session_mention_targets_match, read_ai_session_mention_spans, AiSessionMentionSpan,
    AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER, AI_SESSION_INSTANCE_MENTIONS_HEADER,
    AI_SESSION_MENTIONS_HEADER, AI_SESSION_RESOURCE_MENTIONS_HEADER,
};
pub use message_trigger::{normalize_ai_session_message_trigger, read_ai_session_message_trigger};
pub use next_input::{
    ai_session_next_input_context, ai_session_next_input_messages_are_strict_prefix,
    ai_session_next_input_output_schema, ai_session_next_input_prompt,
    ai_session_next_input_window_start, build_ai_session_next_input_messages,
    create_ai_session_next_input_message_plan, parse_ai_session_next_input_suggestion,
    AiSessionNextInputMessage, AiSessionNextInputMessagePlan,
    AiSessionNextInputSuggestionReasoningEffort, AiSessionNextInputTurnSnapshot,
    AI_SESSION_NEXT_INPUT_CONTEXT_MAX_BYTES, AI_SESSION_NEXT_INPUT_MAX_WINDOW_TURNS,
    AI_SESSION_NEXT_INPUT_MIN_TURNS, AI_SESSION_NEXT_INPUT_RESPONSE_MAX_BYTES,
    AI_SESSION_NEXT_INPUT_SYSTEM_PROMPT, AI_SESSION_NEXT_INPUT_WINDOW_STEP_TURNS,
};
pub use opencode::{
    OpenCodeClosedSessionIds, OpenCodeConnection, OpenCodeConnectionProvider,
    OpenCodeModelSelectionProjector, OpenCodeSessionProvider, OpenCodeTrackedSession,
};
pub use persistence_settings::{
    AiSessionPersistenceSettingsError, AiSessionPersistenceSettingsStore,
};
pub use provider::{
    invalidate_disconnected_provider_session, AiSessionActionResult, AiSessionAttachmentInput,
    AiSessionAttachmentSourceInput, AiSessionBuiltinModelSelection, AiSessionBuiltinProvider,
    AiSessionControlProvider, AiSessionController, AiSessionCreateInput, AiSessionCreateResult,
    AiSessionEntityModelSelection, AiSessionForkResult, AiSessionManagedCreateOptions,
    AiSessionMessageDeliveryState, AiSessionMessageInput, AiSessionModelSelection,
    AiSessionModelSelectionIntent, AiSessionModelSelectionResolver, AiSessionModelSelectionSource,
    AiSessionPermissionMode, AiSessionReference, AiSessionResumeResult, AiSessionRuntimePathInput,
    AiSessionSendMode, AiSessionStoryAgentToolResolver, ProviderAction, ProviderApprovalObserver,
    ProviderApprovalUpdate, ProviderAttachment, ProviderCreateInput, ProviderCreateResult,
    ProviderError, ProviderEvent, ProviderForkCreation, ProviderForkInput, ProviderMessage,
    ProviderMessageInput, ProviderResumeResult, ProviderSideChatForkInput, TriggerDispatchGate,
    AI_SESSION_BUILTIN_PROVIDERS,
};
pub use provider_snapshot::ProviderSessionSnapshot;
pub use references::is_workspace_reference_path;
pub use resource_mentions::{
    build_terminal_resource_dispatch_context, normalize_browser_target_resource_target,
    normalize_terminal_resource_target, BrowserTargetResourceTarget, TerminalResourceTarget,
    AI_SESSION_TERMINAL_DISPATCH_CONTEXT_MAX_LENGTH, AI_SESSION_TERMINAL_DISPATCH_ITEM_MAX_LENGTH,
};
pub use timeline::{
    ai_session_timeline_item_revision, ai_session_timeline_revision,
    ai_session_tool_activity_window, sync_ai_session_timeline_items, validate_known_timeline_items,
    AiSessionTimelineError, AiSessionTimelineStore,
};
pub use title::{
    ai_session_title_output_schema, ai_session_title_prompt, parse_ai_session_title,
    AiSessionStructuredMessage, AiSessionStructuredModelGenerator, AiSessionStructuredModelInput,
    AiSessionTitleGenerator, AiSessionTitleInput, AI_SESSION_TITLE_MAX_CHARS,
    AI_SESSION_TITLE_PROMPT_MAX_BYTES,
};
pub use workspace_mentions::{workspace_mention_source, WorkspaceMentionSource};

#[derive(Debug, Error)]
pub enum AiSessionStoreError {
    #[error("AI Session is changing lifecycle or does not support color tags.")]
    ColorTagsUnavailable,
    #[error("AI Session is changing lifecycle or does not support pinning.")]
    PinnedUnavailable,
    #[error("AI Session id is invalid.")]
    InvalidId,
    #[error("AI Session was not found.")]
    NotFound,
    #[error("AI Session title changed before the rename was applied.")]
    TitleConflict,
    #[error("AI Session queue changed at revision {current_revision}.")]
    QueueRevisionConflict { current_revision: u64 },
    #[error("Queued message was not found.")]
    QueueItemNotFound,
    #[error("Only queued messages can be edited.")]
    QueueItemNotEditable,
    #[error("Queue order must contain every currently queued message exactly once.")]
    QueueOrderInvalid,
    #[error("AI Session persistence failed: {0}")]
    Io(#[from] std::io::Error),
    #[error("AI Session data is invalid.")]
    InvalidSession,
    #[error("AI Session serialization failed: {0}")]
    Json(#[from] serde_json::Error),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiSession {
    pub id: String,
    pub agent: String,
    #[serde(default = "default_creation_source")]
    pub creation_source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lineage: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_meta: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_selection: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub story_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_binding_keys: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actions: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_turn_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_ai_session_color_tags",
        skip_serializing_if = "Option::is_none"
    )]
    pub color_tags: Option<Vec<AiSessionTagColor>>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd_folder_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turns: Option<Vec<Value>>,
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default = "default_phase")]
    pub phase: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_message_item_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_message_control_plane_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_tool: Option<Value>,
    #[serde(default)]
    pub tool_calls_since_last_message: u64,
    #[serde(default)]
    pub sub_agents: Vec<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub goal: Option<AiSessionGoal>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transcript_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transcript_size: Option<u64>,
    #[serde(default)]
    pub started_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    pub counters: AiSessionCounters,
    #[serde(default)]
    pub queue: AiSessionQueue,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_input_suggestion: Option<AiSessionNextInputSuggestion>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_input_suggestion_error: Option<AiSessionNextInputSuggestionError>,
    #[serde(default)]
    pub unread: bool,
}

fn ai_session_pin_eligible(story_id: Option<&str>, lineage: Option<&Value>) -> bool {
    story_id.is_some_and(|story_id| !story_id.trim().is_empty())
        && is_ai_session_root_lineage(lineage)
}

fn normalize_ai_session_pin(session: &mut AiSession, current: Option<&AiSession>) {
    if !ai_session_pin_eligible(session.story_id.as_deref(), session.lineage.as_ref()) {
        session.pinned = false;
        return;
    }
    session.pinned = match current {
        Some(current) if current.story_id == session.story_id => current.pinned,
        Some(_) => false,
        None => session.pinned,
    };
}

fn is_active_sub_agent_status(status: &str) -> bool {
    matches!(status, "pending-init" | "running")
}

fn is_current_sub_agent(agent: &Value) -> bool {
    agent["status"]
        .as_str()
        .is_some_and(is_active_sub_agent_status)
}

impl AiSession {
    /// Apply a snapshot that has lifecycle/metadata but no conversation turns.
    /// Such observations cannot settle an accepted prompt whose response has
    /// not arrived, nor can they rewrite turn content/revisions or body clocks.
    pub fn apply_metadata_snapshot_lifecycle(
        &mut self,
        status: Option<&str>,
        phase: Option<&str>,
        mut actions: Value,
    ) {
        let pending = self.status == "running"
            && self.active_turn_id.as_deref().is_some_and(|id| {
                let turn = self
                    .turns
                    .as_deref()
                    .unwrap_or_default()
                    .iter()
                    .find(|turn| turn["id"] == id || turn["providerTurnId"] == id);
                turn.is_none_or(|turn| {
                    ["summary", "lastMessage"]
                        .iter()
                        .all(|key| turn[*key].as_str().is_none_or(|text| text.is_empty()))
                })
            });
        if !pending {
            if let Some(status) = status {
                self.unread = if matches!(status, "running" | "waiting") {
                    false
                } else {
                    self.unread || matches!(self.status.as_str(), "running" | "waiting")
                };
                self.status = status.to_string();
                if matches!(status, "idle" | "failed") {
                    self.active_turn_id = None;
                }
            } else if matches!(self.status.as_str(), "running" | "waiting") {
                self.unread = false;
            }
            if let Some(phase) = phase {
                self.phase = phase.to_string();
            }
        }
        actions["interrupt"] = Value::Bool(matches!(self.status.as_str(), "running" | "waiting"));
        self.actions = Some(actions);
    }

    pub fn from_history_item(
        item: &AiSessionHistoryItem,
        previous: Option<&AiSession>,
        model_selection: Option<Value>,
        reasoning_effort: Option<String>,
    ) -> Self {
        let started_at = previous
            .map(|session| session.started_at.clone())
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| item.last_active_at.clone());
        Self {
            id: item.id.clone(),
            agent: item.agent.clone(),
            creation_source: item.creation_source.clone(),
            app_session_id: None,
            app_id: Some(item.agent.clone()),
            provider_session_id: Some(item.provider_session_id.clone()),
            lineage: item.lineage.clone(),
            provider_meta: None,
            model_selection,
            reasoning_effort,
            story_id: item.story_id.clone(),
            app_binding_keys: None,
            actions: None,
            active_turn_id: None,
            title: item.title.clone(),
            color_tags: match previous {
                Some(current) => Some(current.color_tags.clone().unwrap_or_default()),
                None => item.color_tags.clone(),
            },
            pinned: ai_session_pin_eligible(item.story_id.as_deref(), item.lineage.as_ref())
                && match previous {
                    Some(current) => current.story_id == item.story_id && current.pinned,
                    None => item.pinned,
                },
            cwd: Some(item.cwd.clone()),
            cwd_folder_id: item.cwd_folder_id.clone(),
            user_prompt: item.user_prompt.clone(),
            turns: previous.and_then(|session| session.turns.clone()),
            status: "idle".to_string(),
            phase: "unknown".to_string(),
            summary: None,
            last_message: item.last_message.clone(),
            last_message_item_id: None,
            last_message_control_plane_id: None,
            current_tool: None,
            tool_calls_since_last_message: 0,
            sub_agents: Vec::new(),
            goal: previous.and_then(|session| session.goal.clone()),
            transcript_path: None,
            transcript_size: None,
            started_at,
            updated_at: now_iso(),
            completed_at: None,
            error: None,
            counters: previous
                .map(|session| session.counters.clone())
                .unwrap_or_default(),
            queue: previous
                .map(|session| session.queue.clone())
                .unwrap_or_default(),
            next_input_suggestion: None,
            next_input_suggestion_error: None,
            unread: previous.is_some_and(|session| session.unread),
        }
    }

    fn summary_actions(&self) -> Value {
        let configured = self.actions.as_ref().and_then(Value::as_object);
        let configured_bool = |field: &str| {
            configured
                .and_then(|actions| actions.get(field))
                .and_then(Value::as_bool)
        };
        let active = matches!(self.status.as_str(), "running" | "waiting");
        let has_provider_session = self
            .provider_session_id
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty());
        let has_app_session = self
            .app_session_id
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty());
        if is_ai_session_side_chat_lineage(self.lineage.as_ref()) {
            let mut actions = serde_json::json!({
                "send": configured_bool("send").unwrap_or(self.status != "running"),
                "interrupt": active && configured_bool("interrupt").unwrap_or(true),
                "approval": self.status == "waiting"
                    && self.phase == "approval"
                    && configured_bool("approval").unwrap_or(true),
                "close": configured_bool("close").unwrap_or(has_provider_session),
            });
            if actions["approval"] == true {
                if let Some(request) = configured.and_then(|actions| actions.get("approvalRequest"))
                {
                    actions["approvalRequest"] = request.clone();
                }
            }
            return actions;
        }
        let mut actions = serde_json::json!({
            "send": configured_bool("send").unwrap_or(true),
            "interrupt": active && configured_bool("interrupt").unwrap_or(true),
            "approval": self.status == "waiting"
                && self.phase == "approval"
                && configured_bool("approval").unwrap_or(true),
            "fork": configured_bool("fork").unwrap_or(false),
            "rename": configured_bool("rename").unwrap_or(false),
            "setColorTag": true,
            "openApp": configured_bool("openApp")
                .unwrap_or(has_provider_session && !has_app_session),
            "close": configured_bool("close").unwrap_or(has_provider_session),
        });
        if let Some(side_chat) = configured.and_then(|actions| actions.get("sideChat")) {
            actions["sideChat"] = side_chat.clone();
        }
        if ai_session_pin_eligible(self.story_id.as_deref(), self.lineage.as_ref()) {
            actions["setPinned"] = Value::Bool(true);
        }
        if actions["approval"] == true {
            if let Some(request) = configured.and_then(|actions| actions.get("approvalRequest")) {
                actions["approvalRequest"] = request.clone();
            }
        }
        actions
    }

    pub fn summary(&self) -> AiSessionSummary {
        let meaningful_turns = self.conversation_turns();
        let latest_turn_ref = meaningful_turns.last().and_then(|turn| {
            Some(AiSessionLatestTurnRef {
                id: turn.get("id")?.as_str()?.to_string(),
                body_revision: turn_body_revision(turn),
            })
        });
        let last_user_turn = meaningful_turns.iter().copied().rev().find(|turn| {
            turn.get("userPrompt")
                .and_then(Value::as_str)
                .is_some_and(|value| !value.trim().is_empty())
                || turn
                    .get("userMessages")
                    .and_then(Value::as_array)
                    .is_some_and(|items| {
                        items.iter().any(|message| {
                            message
                                .get("text")
                                .and_then(Value::as_str)
                                .is_some_and(|text| !text.trim().is_empty())
                                || message
                                    .get("attachments")
                                    .and_then(Value::as_array)
                                    .is_some_and(|attachments| !attachments.is_empty())
                        })
                    })
        });
        let last_user_message_at = last_user_turn
            .and_then(|turn| {
                turn.get("startedAt")
                    .or_else(|| turn.get("updatedAt"))
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
            })
            .or_else(|| {
                self.user_prompt
                    .as_deref()
                    .filter(|value| !value.trim().is_empty())
                    .map(|_| self.started_at.clone())
            });
        let retained_user_prompt = last_user_turn.and_then(|turn| {
            let messages = turn.get("userMessages").and_then(Value::as_array)?;
            let text = messages
                .iter()
                .filter_map(|message| message.get("text").and_then(Value::as_str))
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .collect::<Vec<_>>()
                .join("\n\n");
            if !text.is_empty() {
                return Some(text);
            }
            messages
                .iter()
                .find_map(|message| message.get("trigger"))
                .and_then(|trigger| trigger.get("name"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(ToString::to_string)
        });
        let user_prompt = retained_user_prompt.or_else(|| self.user_prompt.clone());
        let current_tool = self.current_tool.as_ref().map(|tool| {
            let mut tool = tool.clone();
            if let Some(object) = tool.as_object_mut() {
                object.remove("inputPreview");
            }
            tool
        });
        AiSessionSummary {
            id: self.id.clone(),
            agent: self.agent.clone(),
            creation_source: self.creation_source.clone(),
            app_session_id: self.app_session_id.clone(),
            app_id: self.app_id.clone(),
            provider_session_id: self.provider_session_id.clone(),
            lineage: self.lineage.clone(),
            provider_meta: None,
            model_selection: self.model_selection.clone(),
            reasoning_effort: self.reasoning_effort.clone(),
            story_id: self.story_id.clone(),
            app_binding_keys: self.app_binding_keys.as_ref().map(|keys| {
                keys.iter()
                    .take(3)
                    .map(|value| compact_text(value, 120))
                    .collect()
            }),
            actions: Some(self.summary_actions()),
            active_turn_id: self.active_turn_id.clone(),
            title: self.title.clone(),
            color_tags: Some(self.color_tags.clone().unwrap_or_default()),
            pinned: self.pinned,
            cwd: self.cwd.as_deref().map(|value| compact_text(value, 512)),
            cwd_folder_id: self.cwd_folder_id.clone(),
            user_prompt: user_prompt.as_deref().map(|value| compact_text(value, 400)),
            detail_revision: Some(self.detail_revision()),
            turns_revision: Some(self.turns_revision()),
            latest_turn_ref,
            turn_count: Some(meaningful_turns.len() as u64),
            last_user_message_at,
            turns: None,
            status: self.status.clone(),
            phase: self.phase.clone(),
            summary: self
                .summary
                .as_deref()
                .map(|value| compact_text(value, 300)),
            last_message: self
                .last_message
                .as_deref()
                .map(|value| compact_text(value, 800)),
            last_message_item_id: self.last_message_item_id.clone(),
            current_tool,
            tool_calls_since_last_message: self.tool_calls_since_last_message,
            sub_agents: Vec::new(),
            goal: self.goal.clone(),
            sub_agent_count: Some(self.sub_agents.len() as u64),
            started_at: self.started_at.clone(),
            updated_at: self.updated_at.clone(),
            error: self.error.as_deref().map(|value| compact_text(value, 300)),
            queue: AiSessionQueue {
                revision: self.queue.revision,
                pending_count: self.queue.pending_count,
                paused: self.queue.paused.unwrap_or(false).then_some(true),
                items: Vec::new(),
            },
            next_input_suggestion: self.next_input_suggestion.clone(),
            next_input_suggestion_error: self.next_input_suggestion_error.clone(),
            unread: self.unread,
        }
    }

    pub fn is_bound(&self, running_app_sessions: &HashSet<String>) -> bool {
        match self.app_session_id.as_deref() {
            Some(app_session_id) => running_app_sessions.contains(app_session_id),
            None => self.creation_source == "ai-session" && self.provider_session_id.is_some(),
        }
    }

    pub fn detail(&self) -> Value {
        let mut detail = Map::new();
        insert_optional(&mut detail, "appBindingKeys", self.app_binding_keys.clone());
        insert_optional(&mut detail, "cwd", self.cwd.clone());
        insert_optional(&mut detail, "error", self.error.clone());
        insert_optional(&mut detail, "providerMeta", self.provider_meta.clone());
        detail.insert(
            "queue".to_string(),
            serde_json::to_value(&self.queue).unwrap_or(Value::Null),
        );
        detail.insert(
            "subAgents".to_string(),
            Value::Array(self.sub_agents.clone()),
        );
        Value::Object(detail)
    }

    pub fn detail_revision(&self) -> String {
        let mut detail = self.detail();
        if let Some(object) = detail.as_object_mut() {
            insert_optional(object, "modelSelection", self.model_selection.clone());
            insert_optional(object, "reasoningEffort", self.reasoning_effort.clone());
        }
        revision_hash(&detail)
    }

    pub fn conversation_turns(&self) -> Vec<&Value> {
        self.turns
            .as_deref()
            .unwrap_or_default()
            .iter()
            .filter(|turn| {
                self.active_turn_id.as_deref().is_some_and(|id| {
                    !id.is_empty() && (turn["id"] == id || turn["providerTurnId"] == id)
                }) || is_meaningful_turn(turn)
            })
            .collect()
    }

    pub fn turns_revision(&self) -> String {
        let index = self
            .conversation_turns()
            .into_iter()
            .map(|turn| {
                let mut entry = Map::new();
                if let Some(id) = turn.get("id") {
                    entry.insert("id".to_string(), id.clone());
                }
                if let Some(provider_turn_id) = turn.get("providerTurnId") {
                    entry.insert("providerTurnId".to_string(), provider_turn_id.clone());
                }
                entry.insert(
                    "bodyRevision".to_string(),
                    Value::String(turn_body_revision(turn)),
                );
                Value::Object(entry)
            })
            .collect::<Vec<_>>();
        revision_hash(&Value::Array(index))
    }
}

pub fn ai_session_turn_body_revision(turn: &Value) -> String {
    turn_body_revision(turn)
}

/// Projects persisted AI Session values onto the protocol's optional-field
/// representation. Persisted provider data may contain `null` for optional
/// fields, while the wire contract omits absent optional fields and does not
/// accept `null` in their place.
pub fn sanitize_ai_session_protocol_value(value: &Value) -> Value {
    let mut projected = value.clone();
    strip_null_object_fields(&mut projected);
    projected
}

pub(crate) fn strip_null_object_fields(value: &mut Value) {
    match value {
        Value::Array(items) => {
            for item in items {
                strip_null_object_fields(item);
            }
        }
        Value::Object(object) => {
            object.retain(|_, value| !value.is_null());
            for value in object.values_mut() {
                strip_null_object_fields(value);
            }
        }
        _ => {}
    }
}

#[derive(Debug)]
pub struct AiSessionRuntime {
    sessions: RwLock<BTreeMap<String, AiSession>>,
    stream_id: String,
    revision: AtomicU64,
    last_event_at: RwLock<String>,
    persistence_status: RwLock<AiSessionPersistenceStatus>,
    persistence_dir: Option<PathBuf>,
    mutation: Mutex<()>,
    color_tag_freezes: Mutex<BTreeMap<String, usize>>,
    pin_freezes: Mutex<BTreeMap<String, usize>>,
    pending_removed_ids: Mutex<BTreeSet<String>>,
    conversation_attachments: RwLock<Option<std::sync::Arc<AiSessionConversationAttachmentStore>>>,
}

pub struct AiSessionColorTagFreeze<'a> {
    runtime: &'a AiSessionRuntime,
    ids: Vec<String>,
}

pub struct AiSessionPinFreeze<'a> {
    runtime: &'a AiSessionRuntime,
    ids: Vec<String>,
}

impl Drop for AiSessionColorTagFreeze<'_> {
    fn drop(&mut self) {
        let mut frozen = self
            .runtime
            .color_tag_freezes
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        for id in &self.ids {
            if let std::collections::btree_map::Entry::Occupied(mut entry) =
                frozen.entry(id.clone())
            {
                if *entry.get() == 1 {
                    entry.remove();
                } else {
                    *entry.get_mut() -= 1;
                }
            }
        }
    }
}

impl Drop for AiSessionPinFreeze<'_> {
    fn drop(&mut self) {
        let mut frozen = self
            .runtime
            .pin_freezes
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        for id in &self.ids {
            if let std::collections::btree_map::Entry::Occupied(mut entry) =
                frozen.entry(id.clone())
            {
                if *entry.get() == 1 {
                    entry.remove();
                } else {
                    *entry.get_mut() -= 1;
                }
            }
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionPersistenceStatus {
    pub degraded: bool,
    pub failure_count: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovered_at: Option<String>,
}

#[derive(Debug, Clone)]
pub struct EnqueuedAiSessionMessage {
    pub session: AiSession,
    pub queue_id: String,
}

impl Default for AiSessionRuntime {
    fn default() -> Self {
        Self::new("standalone", None)
    }
}

impl AiSessionRuntime {
    pub fn new(instance_id: &str, persistence_dir: Option<PathBuf>) -> Self {
        let runtime = Self {
            sessions: RwLock::new(BTreeMap::new()),
            stream_id: format!("ais_{instance_id}_{}", Uuid::new_v4()),
            revision: AtomicU64::new(0),
            last_event_at: RwLock::new(now_iso()),
            persistence_status: RwLock::new(AiSessionPersistenceStatus::default()),
            persistence_dir,
            mutation: Mutex::new(()),
            color_tag_freezes: Mutex::new(BTreeMap::new()),
            pin_freezes: Mutex::new(BTreeMap::new()),
            pending_removed_ids: Mutex::new(BTreeSet::new()),
            conversation_attachments: RwLock::new(None),
        };
        if let Some(directory) = runtime.persistence_dir.as_deref() {
            runtime.load(directory);
        }
        runtime
    }

    pub fn set_conversation_attachments(
        &self,
        store: std::sync::Arc<AiSessionConversationAttachmentStore>,
    ) {
        *self
            .conversation_attachments
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(store);
    }

    pub fn stream_id(&self) -> &str {
        &self.stream_id
    }

    pub fn revision(&self) -> u64 {
        self.revision.load(Ordering::SeqCst)
    }

    pub fn last_event_at(&self) -> String {
        self.last_event_at
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub fn persistence_snapshot(&self) -> AiSessionPersistenceStatus {
        self.persistence_status
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub fn get(&self, id: &str) -> Option<AiSession> {
        if !is_safe_session_id(id) {
            return None;
        }
        self.sessions
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(id)
            .cloned()
    }

    pub fn get_by_provider_session_id(
        &self,
        agent: &str,
        provider_session_id: &str,
    ) -> Option<AiSession> {
        if provider_session_id.trim().is_empty() {
            return None;
        }
        self.sessions
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .values()
            .find(|session| {
                session.agent == agent
                    && session.provider_session_id.as_deref() == Some(provider_session_id)
            })
            .cloned()
    }

    pub fn list(&self) -> Vec<AiSession> {
        let sessions = self
            .sessions
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .values()
            .cloned()
            .collect::<Vec<_>>();
        let mut by_identity = BTreeMap::<String, AiSession>::new();
        for session in sessions {
            let key = session_identity_key(&session);
            match by_identity.get(&key) {
                Some(existing) if !better_canonical_session(&session, existing) => {}
                _ => {
                    by_identity.insert(key, session);
                }
            }
        }
        let mut sessions = by_identity.into_values().collect::<Vec<_>>();
        sessions.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
        sessions
    }

    pub fn root_sessions(&self) -> Vec<AiSession> {
        self.list()
            .into_iter()
            .filter(|session| is_ai_session_root_lineage(session.lineage.as_ref()))
            .collect()
    }

    pub fn side_chats_for_parent(&self, parent_ai_session_id: &str) -> Vec<AiSession> {
        let Some(parent) = self.get(parent_ai_session_id) else {
            return Vec::new();
        };
        if !is_ai_session_root_lineage(parent.lineage.as_ref()) {
            return Vec::new();
        }
        let Some(parent_provider_session_id) = parent
            .provider_session_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        else {
            return Vec::new();
        };
        self.list()
            .into_iter()
            .filter(|session| {
                session.agent == parent.agent
                    && ai_session_side_chat_parent_provider_session_id(session.lineage.as_ref())
                        == Some(parent_provider_session_id)
            })
            .collect()
    }

    pub fn save(&self, mut session: AiSession) -> Result<AiSession, AiSessionStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(current) = self.get(&session.id) {
            session.color_tags = current.color_tags.clone();
            normalize_ai_session_pin(&mut session, Some(&current));
        } else {
            normalize_ai_session_pin(&mut session, None);
        }
        let saved = self.save_locked(&mut session)?;
        self.pending_removed_ids
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&saved.id);
        Ok(saved)
    }

    fn save_locked(&self, session: &mut AiSession) -> Result<AiSession, AiSessionStoreError> {
        if !is_safe_session_id(&session.id) {
            return Err(AiSessionStoreError::InvalidId);
        }
        if session.started_at.is_empty() {
            session.started_at = now_iso();
        }
        if session.updated_at.is_empty() {
            session.updated_at = now_iso();
        }
        let sanitized =
            persistence::sanitize_runtime_session(&serde_json::to_value(session.clone())?)
                .ok_or(AiSessionStoreError::InvalidSession)?;
        *session = sanitized;
        if let Err(error) = self.write_session(session) {
            self.report_persistence_failure();
            return Err(error);
        }
        self.clear_persistence_failure();
        self.sessions
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(session.id.clone(), session.clone());
        self.bump_revision();
        Ok(session.clone())
    }

    pub fn remove(&self, id: &str) -> Result<Option<AiSession>, AiSessionStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !is_safe_session_id(id) {
            return Ok(None);
        }
        let exists = self
            .sessions
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .contains_key(id);
        if !exists {
            return Ok(None);
        }
        if let Some(directory) = self.persistence_dir.as_deref() {
            match std::fs::remove_file(directory.join(format!("{id}.json"))) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(AiSessionStoreError::Io(error)),
            }
        }
        let removed = self
            .sessions
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(id);
        if removed.is_some() {
            self.bump_revision();
            self.pending_removed_ids
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .insert(id.to_string());
        }
        Ok(removed)
    }

    pub fn take_removed_session_ids(&self) -> Vec<String> {
        let mut removed = self
            .pending_removed_ids
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let ids = removed.iter().cloned().collect();
        removed.clear();
        ids
    }

    pub fn rename(
        &self,
        id: &str,
        title: &str,
        expected_title: Option<&str>,
    ) -> Result<AiSession, AiSessionStoreError> {
        self.rename_with_disposition(id, title, expected_title)
            .map(|(session, _)| session)
    }

    pub fn rename_with_disposition(
        &self,
        id: &str,
        title: &str,
        expected_title: Option<&str>,
    ) -> Result<(AiSession, bool), AiSessionStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut session = self.get(id).ok_or(AiSessionStoreError::NotFound)?;
        let current_title = session.title.as_deref().unwrap_or_default();
        if expected_title.is_some_and(|expected| current_title != expected) {
            return Err(AiSessionStoreError::TitleConflict);
        }
        let title = title.trim().to_string();
        if current_title == title {
            return Ok((session, false));
        }
        session.title = Some(title);
        session.updated_at = now_iso();
        self.save_locked(&mut session)
            .map(|session| (session, true))
    }

    pub fn mark_read(&self, id: &str) -> Result<AiSession, AiSessionStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut session = self.get(id).ok_or(AiSessionStoreError::NotFound)?;
        if !session.unread {
            return Ok(session);
        }
        session.unread = false;
        self.save_locked(&mut session)
    }

    pub fn mark_unread(&self, id: &str) -> Result<AiSession, AiSessionStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut session = self.get(id).ok_or(AiSessionStoreError::NotFound)?;
        if session.unread {
            return Ok(session);
        }
        session.unread = true;
        self.save_locked(&mut session)
    }

    pub fn freeze_color_tags(&self, ids: Vec<String>) -> AiSessionColorTagFreeze<'_> {
        let _mutation = self.mutation.lock().unwrap_or_else(|err| err.into_inner());
        let mut frozen = self
            .color_tag_freezes
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        for id in &ids {
            *frozen.entry(id.clone()).or_default() += 1;
        }
        AiSessionColorTagFreeze { runtime: self, ids }
    }

    pub fn set_color_tag(
        &self,
        id: &str,
        color: AiSessionTagColor,
        selected: bool,
    ) -> Result<AiSessionSetColorTagResult, AiSessionStoreError> {
        let _mutation = self.mutation.lock().unwrap_or_else(|err| err.into_inner());
        let mut session = self.get(id).ok_or(AiSessionStoreError::NotFound)?;
        if is_ai_session_side_chat_lineage(session.lineage.as_ref())
            || self
                .color_tag_freezes
                .lock()
                .unwrap_or_else(|err| err.into_inner())
                .contains_key(id)
        {
            return Err(AiSessionStoreError::ColorTagsUnavailable);
        }
        let tags = session.color_tags.get_or_insert_with(Vec::new);
        match (tags.binary_search(&color), selected) {
            (Ok(index), false) => {
                tags.remove(index);
            }
            (Err(index), true) => tags.insert(index, color),
            _ => {
                return Ok(AiSessionSetColorTagResult {
                    session_id: id.to_string(),
                    disposition: AiSessionColorTagDisposition::Unchanged,
                })
            }
        }
        self.save_locked(&mut session)?;
        Ok(AiSessionSetColorTagResult {
            session_id: id.to_string(),
            disposition: AiSessionColorTagDisposition::Updated,
        })
    }

    pub fn freeze_pinned(&self, ids: Vec<String>) -> AiSessionPinFreeze<'_> {
        let _mutation = self.mutation.lock().unwrap_or_else(|err| err.into_inner());
        let mut frozen = self
            .pin_freezes
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        for id in &ids {
            *frozen.entry(id.clone()).or_default() += 1;
        }
        AiSessionPinFreeze { runtime: self, ids }
    }

    pub fn set_pinned(
        &self,
        id: &str,
        pinned: bool,
    ) -> Result<AiSessionSetPinnedResult, AiSessionStoreError> {
        let _mutation = self.mutation.lock().unwrap_or_else(|err| err.into_inner());
        let mut session = self.get(id).ok_or(AiSessionStoreError::NotFound)?;
        if !ai_session_pin_eligible(session.story_id.as_deref(), session.lineage.as_ref())
            || self
                .pin_freezes
                .lock()
                .unwrap_or_else(|err| err.into_inner())
                .contains_key(id)
        {
            return Err(AiSessionStoreError::PinnedUnavailable);
        }
        if session.pinned == pinned {
            return Ok(AiSessionSetPinnedResult {
                session_id: id.to_string(),
                disposition: AiSessionPinDisposition::Unchanged,
            });
        }
        session.pinned = pinned;
        self.save_locked(&mut session)?;
        Ok(AiSessionSetPinnedResult {
            session_id: id.to_string(),
            disposition: AiSessionPinDisposition::Updated,
        })
    }

    pub fn update<F>(&self, id: &str, mutate: F) -> Result<AiSession, AiSessionStoreError>
    where
        F: FnOnce(&mut AiSession) -> Result<bool, AiSessionStoreError>,
    {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut session = self.get(id).ok_or(AiSessionStoreError::NotFound)?;
        let current = session.clone();
        let changed = mutate(&mut session)?;
        normalize_ai_session_pin(&mut session, Some(&current));
        if !changed && session.pinned == current.pinned {
            return Ok(session);
        }
        session.updated_at = now_iso();
        self.save_locked(&mut session)
    }

    pub fn set_next_input_suggestion(
        &self,
        id: &str,
        suggestion: Option<AiSessionNextInputSuggestion>,
    ) -> Result<bool, AiSessionStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut session = self.get(id).ok_or(AiSessionStoreError::NotFound)?;
        if session.next_input_suggestion == suggestion
            && session.next_input_suggestion_error.is_none()
        {
            return Ok(false);
        }
        session.next_input_suggestion = suggestion;
        session.next_input_suggestion_error = None;
        self.save_locked(&mut session)?;
        Ok(true)
    }

    pub fn set_next_input_suggestion_error(
        &self,
        id: &str,
        error: Option<AiSessionNextInputSuggestionError>,
    ) -> Result<bool, AiSessionStoreError> {
        let _guard = self
            .mutation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut session = self.get(id).ok_or(AiSessionStoreError::NotFound)?;
        if session.next_input_suggestion_error == error && session.next_input_suggestion.is_none() {
            return Ok(false);
        }
        session.next_input_suggestion = None;
        session.next_input_suggestion_error = error;
        self.save_locked(&mut session)?;
        Ok(true)
    }

    pub fn clear_next_input_suggestions(&self) -> usize {
        let mut cleared = 0;
        for session in self.list() {
            if (session.next_input_suggestion.is_some()
                || session.next_input_suggestion_error.is_some())
                && self
                    .set_next_input_suggestion(&session.id, None)
                    .unwrap_or(false)
            {
                cleared += 1;
            }
        }
        cleared
    }

    pub fn queue(&self, id: &str) -> Option<AiSessionQueue> {
        self.get(id).map(|session| session.queue)
    }

    pub fn enqueue_message(
        &self,
        id: &str,
        message: &str,
        attachments: Vec<Value>,
        references: Vec<Value>,
        permission_mode: Option<&str>,
        message_id: Option<&str>,
    ) -> Result<Option<EnqueuedAiSessionMessage>, AiSessionStoreError> {
        self.enqueue_annotated_message(
            id,
            message,
            attachments,
            references,
            permission_mode,
            message_id,
            &[],
            None,
            None,
        )
    }

    fn enqueue_annotated_message(
        &self,
        id: &str,
        message: &str,
        attachments: Vec<Value>,
        references: Vec<Value>,
        permission_mode: Option<&str>,
        message_id: Option<&str>,
        mentions: &[AiSessionMentionSpan],
        trigger: Option<&AiSessionMessageTrigger>,
        sender_control_plane_id: Option<&str>,
    ) -> Result<Option<EnqueuedAiSessionMessage>, AiSessionStoreError> {
        let message = message.trim_matches(controlled_instance_core::text::is_js_whitespace);
        if message.chars().count() > 20_000
            || (message.is_empty() && attachments.is_empty() && references.is_empty())
        {
            return Err(AiSessionStoreError::QueueItemNotEditable);
        }
        let queue_id = format!("aiq_{}", &Uuid::new_v4().simple().to_string()[..20]);
        let queued_id = queue_id.clone();
        let mut queued_item = false;
        let session = self.update(id, |session| {
            normalize_queue(session);
            if session.queue.items.len() >= 100 {
                return Ok(false);
            }
            let timestamp = now_iso();
            let mut item = Map::new();
            item.insert("id".to_string(), Value::String(queued_id.clone()));
            if let Some(message_id) = message_id {
                item.insert(
                    "messageId".to_string(),
                    Value::String(message_id.to_string()),
                );
            }
            item.insert("message".to_string(), Value::String(message.to_string()));
            item.insert("attachments".to_string(), Value::Array(attachments));
            item.insert("references".to_string(), Value::Array(references));
            if !mentions.is_empty() {
                item.insert("mentions".to_string(), serde_json::json!(mentions));
            }
            if let Some(trigger) = trigger {
                item.insert(
                    "trigger".to_string(),
                    serde_json::to_value(trigger).unwrap_or(Value::Null),
                );
            }
            if let Some(sender_control_plane_id) = sender_control_plane_id
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                item.insert(
                    "senderControlPlaneId".to_string(),
                    Value::String(sender_control_plane_id.to_string()),
                );
            }
            if let Some(permission_mode) = permission_mode {
                item.insert(
                    "permissionMode".to_string(),
                    Value::String(permission_mode.to_string()),
                );
            }
            item.insert("status".to_string(), Value::String("queued".to_string()));
            item.insert("createdAt".to_string(), Value::String(timestamp.clone()));
            item.insert("updatedAt".to_string(), Value::String(timestamp));
            session.queue.items.push(Value::Object(item));
            self.bump_queue(session, None);
            queued_item = true;
            Ok(true)
        })?;
        Ok(queued_item.then_some(EnqueuedAiSessionMessage { session, queue_id }))
    }

    pub fn next_queued_item(&self, id: &str) -> Option<Value> {
        self.get(id)?
            .queue
            .items
            .into_iter()
            .find(|item| item.get("status").and_then(Value::as_str) == Some("queued"))
    }

    pub fn set_queue_item_status(
        &self,
        id: &str,
        queue_id: &str,
        status: &str,
        error: Option<&str>,
    ) -> Result<AiSession, AiSessionStoreError> {
        self.update(id, |session| {
            let Some(item) = session
                .queue
                .items
                .iter_mut()
                .find(|item| item.get("id").and_then(Value::as_str) == Some(queue_id))
            else {
                return Err(AiSessionStoreError::QueueItemNotFound);
            };
            let Some(object) = item.as_object_mut() else {
                return Err(AiSessionStoreError::QueueItemNotFound);
            };
            object.insert("status".to_string(), Value::String(status.to_string()));
            match error {
                Some(error) => {
                    object.insert(
                        "error".to_string(),
                        Value::String(compact_text(error, 4000)),
                    );
                }
                None => {
                    object.remove("error");
                }
            }
            object.insert("updatedAt".to_string(), Value::String(now_iso()));
            self.bump_queue(session, None);
            Ok(true)
        })
    }

    pub fn remove_queue_item(
        &self,
        id: &str,
        queue_id: &str,
    ) -> Result<AiSession, AiSessionStoreError> {
        self.update(id, |session| {
            let before = session.queue.items.len();
            session
                .queue
                .items
                .retain(|item| item.get("id").and_then(Value::as_str) != Some(queue_id));
            if session.queue.items.len() == before {
                return Err(AiSessionStoreError::QueueItemNotFound);
            }
            self.bump_queue(session, None);
            Ok(true)
        })
    }

    pub fn retry_queue_item(
        &self,
        id: &str,
        queue_id: &str,
    ) -> Result<AiSession, AiSessionStoreError> {
        self.update(id, |session| {
            let Some(position) = session
                .queue
                .items
                .iter()
                .position(|item| item.get("id").and_then(Value::as_str) == Some(queue_id))
            else {
                return Err(AiSessionStoreError::QueueItemNotFound);
            };
            if !session.queue.items[position].is_object() {
                return Err(AiSessionStoreError::QueueItemNotFound);
            }
            let mut item = session.queue.items.remove(position);
            let object = item.as_object_mut().expect("checked queue item object");
            object.insert("status".to_string(), Value::String("queued".to_string()));
            object.remove("error");
            object.insert("updatedAt".to_string(), Value::String(now_iso()));
            session.queue.items.push(item);
            self.bump_queue(session, None);
            Ok(true)
        })
    }

    pub fn edit_queue_item(
        &self,
        id: &str,
        queue_id: &str,
        expected_revision: u64,
        message: &str,
    ) -> Result<AiSession, AiSessionStoreError> {
        self.edit_queue_item_details(id, queue_id, expected_revision, message, None, None)
    }

    pub fn edit_queue_item_details(
        &self,
        id: &str,
        queue_id: &str,
        expected_revision: u64,
        message: &str,
        message_id: Option<&str>,
        attachments: Option<Vec<Value>>,
    ) -> Result<AiSession, AiSessionStoreError> {
        let message = message.trim();
        if message.chars().count() > 20_000 {
            return Err(AiSessionStoreError::QueueItemNotEditable);
        }
        self.update(id, |session| {
            if session.queue.revision != expected_revision {
                return Err(AiSessionStoreError::QueueRevisionConflict {
                    current_revision: session.queue.revision,
                });
            }
            let Some(item) = session
                .queue
                .items
                .iter_mut()
                .find(|item| item.get("id").and_then(Value::as_str) == Some(queue_id))
            else {
                return Err(AiSessionStoreError::QueueItemNotFound);
            };
            if item.get("status").and_then(Value::as_str) != Some("queued") {
                return Err(AiSessionStoreError::QueueItemNotEditable);
            }
            let attachments_present = attachments.as_ref().map_or_else(
                || {
                    item.get("attachments")
                        .and_then(Value::as_array)
                        .is_some_and(|values| !values.is_empty())
                },
                |values| !values.is_empty(),
            );
            let text_changed = item.get("message").and_then(Value::as_str) != Some(message);
            let clear_mentions = text_changed && item.get("mentions").is_some();
            let references_present = !clear_mentions
                && item
                    .get("references")
                    .and_then(Value::as_array)
                    .is_some_and(|values| !values.is_empty());
            if message.is_empty() && !attachments_present && !references_present {
                return Err(AiSessionStoreError::QueueItemNotEditable);
            }
            if item.get("message").and_then(Value::as_str) == Some(message)
                && message_id.is_none_or(|message_id| {
                    item.get("messageId").and_then(Value::as_str) == Some(message_id)
                })
                && attachments.as_ref().is_none_or(|attachments| {
                    item.get("attachments") == Some(&Value::Array(attachments.clone()))
                })
            {
                return Ok(false);
            }
            let Some(object) = item.as_object_mut() else {
                return Err(AiSessionStoreError::QueueItemNotFound);
            };
            object.insert("message".to_string(), Value::String(message.to_string()));
            if clear_mentions {
                object.remove("mentions");
                object.insert("references".to_string(), Value::Array(Vec::new()));
            }
            if let Some(message_id) = message_id {
                object.insert(
                    "messageId".to_string(),
                    Value::String(message_id.to_string()),
                );
            }
            if let Some(attachments) = attachments {
                object.insert("attachments".to_string(), Value::Array(attachments));
            }
            object.insert("updatedAt".to_string(), Value::String(now_iso()));
            self.bump_queue(session, None);
            Ok(true)
        })
    }

    pub fn reorder_queue_items(
        &self,
        id: &str,
        expected_revision: u64,
        queue_ids: &[String],
    ) -> Result<AiSession, AiSessionStoreError> {
        self.update(id, |session| {
            if session.queue.revision != expected_revision {
                return Err(AiSessionStoreError::QueueRevisionConflict {
                    current_revision: session.queue.revision,
                });
            }
            let queued = session
                .queue
                .items
                .iter()
                .filter(|item| item.get("status").and_then(Value::as_str) == Some("queued"))
                .cloned()
                .collect::<Vec<_>>();
            let requested = queue_ids.iter().collect::<HashSet<_>>();
            if requested.len() != queue_ids.len()
                || queue_ids.len() != queued.len()
                || queued.iter().any(|item| {
                    !item
                        .get("id")
                        .and_then(Value::as_str)
                        .is_some_and(|id| requested.contains(&id.to_string()))
                })
            {
                return Err(AiSessionStoreError::QueueOrderInvalid);
            }
            if queued
                .iter()
                .zip(queue_ids)
                .all(|(item, id)| item.get("id").and_then(Value::as_str) == Some(id.as_str()))
            {
                return Ok(false);
            }
            let by_id = queued
                .into_iter()
                .filter_map(|item| {
                    let id = item.get("id").and_then(Value::as_str)?.to_string();
                    Some((id, item))
                })
                .collect::<BTreeMap<_, _>>();
            session
                .queue
                .items
                .retain(|item| item.get("status").and_then(Value::as_str) != Some("queued"));
            session
                .queue
                .items
                .extend(queue_ids.iter().filter_map(|id| by_id.get(id).cloned()));
            self.bump_queue(session, None);
            Ok(true)
        })
    }

    pub fn set_queue_paused(
        &self,
        id: &str,
        paused: bool,
    ) -> Result<AiSession, AiSessionStoreError> {
        self.update(id, |session| {
            if session.queue.paused.unwrap_or(false) == paused {
                return Ok(false);
            }
            session.queue.paused = paused.then_some(true);
            Ok(true)
        })
    }

    fn bump_queue(&self, session: &mut AiSession, paused: Option<bool>) {
        normalize_queue(session);
        session.queue.revision = session.queue.revision.saturating_add(1);
        if let Some(paused) = paused {
            session.queue.paused = paused.then_some(true);
        }
        session.queue.pending_count = session
            .queue
            .items
            .iter()
            .filter(|item| {
                matches!(
                    item.get("status").and_then(Value::as_str),
                    Some("queued" | "sending")
                )
            })
            .count() as u64;
    }

    pub fn bound_snapshot(&self, running_app_session_ids: &[String]) -> AiSessionsSnapshot {
        self.bound_snapshot_with_limit(running_app_session_ids, AI_SESSION_SNAPSHOT_LIMIT)
    }

    pub fn bound_snapshot_with_limit(
        &self,
        running_app_session_ids: &[String],
        limit: usize,
    ) -> AiSessionsSnapshot {
        let running = running_app_session_ids
            .iter()
            .cloned()
            .collect::<HashSet<_>>();
        let sessions = self
            .list()
            .into_iter()
            .filter(|session| session.is_bound(&running))
            .take(limit)
            .collect::<Vec<_>>();
        self.snapshot_from_sessions(sessions)
    }

    pub fn bound_and_authority_snapshots(
        &self,
        running_app_session_ids: &[String],
    ) -> (AiSessionsSnapshot, AiSessionsSnapshot) {
        let running = running_app_session_ids
            .iter()
            .cloned()
            .collect::<HashSet<_>>();
        let sessions = self.list();
        let bound = sessions
            .iter()
            .filter(|session| session.is_bound(&running))
            .take(AI_SESSION_SNAPSHOT_LIMIT)
            .cloned()
            .collect::<Vec<_>>();
        let authority = self.snapshot_from_sessions(sessions);
        let bound = self.snapshot_from_sessions(bound);
        (bound, authority)
    }

    pub fn authority_snapshot(&self) -> AiSessionsSnapshot {
        self.snapshot_from_sessions(self.list())
    }

    fn snapshot_from_sessions(&self, sessions: Vec<AiSession>) -> AiSessionsSnapshot {
        AiSessionsSnapshot {
            running_count: sessions
                .iter()
                .filter(|session| session.status == "running")
                .count() as u64,
            waiting_count: sessions
                .iter()
                .filter(|session| session.status == "waiting")
                .count() as u64,
            stale_count: 0,
            sessions: sessions
                .into_iter()
                .map(|session| {
                    let owner = self
                        .conversation_attachments
                        .read()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    match owner.as_ref() {
                        Some(owner) => owner.project_session(session).summary(),
                        None => session.summary(),
                    }
                })
                .collect(),
            updated_at: now_iso(),
        }
    }

    fn bump_revision(&self) {
        self.revision.fetch_add(1, Ordering::SeqCst);
        *self
            .last_event_at
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = now_iso();
    }

    fn write_session(&self, session: &AiSession) -> Result<(), AiSessionStoreError> {
        let Some(directory) = self.persistence_dir.as_deref() else {
            return Ok(());
        };
        std::fs::create_dir_all(directory)?;
        if is_ai_session_side_chat_lineage(session.lineage.as_ref()) {
            // Ephemeral side chats stay in the process-local projection only.
            // Remove any stale file left by an interrupted older process.
            match std::fs::remove_file(directory.join(format!("{}.json", session.id))) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(AiSessionStoreError::Io(error)),
            }
            return Ok(());
        }
        let bytes = if session
            .actions
            .as_ref()
            .and_then(|actions| actions.get("approvalRequest"))
            .is_some()
        {
            let mut persisted = session.clone();
            if let Some(actions) = persisted.actions.as_mut().and_then(Value::as_object_mut) {
                actions.remove("approvalRequest");
                actions.insert("approval".into(), Value::Bool(false));
            }
            serde_json::to_vec_pretty(&persisted)?
        } else {
            serde_json::to_vec_pretty(session)?
        };
        let mut file = bytes;
        file.push(b'\n');
        write_atomic(
            &directory.join(format!("{}.json", session.id)),
            &file,
            Some(0o600),
        )?;
        Ok(())
    }

    fn report_persistence_failure(&self) {
        let mut status = self
            .persistence_status
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        status.degraded = true;
        status.failure_count = status.failure_count.saturating_add(1);
        status.recovered_at = None;
    }

    fn clear_persistence_failure(&self) {
        let mut status = self
            .persistence_status
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !status.degraded {
            return;
        }
        status.degraded = false;
        status.recovered_at = Some(now_iso());
    }

    fn load(&self, directory: &Path) {
        let Ok(entries) = std::fs::read_dir(directory) else {
            return;
        };
        let mut sessions = self
            .sessions
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|value| value.to_str()) != Some("json") {
                continue;
            }
            let expected_id = path
                .file_stem()
                .and_then(|value| value.to_str())
                .unwrap_or_default();
            let Ok(bytes) = std::fs::read(&path) else {
                continue;
            };
            let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
                tracing::warn!(path = %path.display(), "ignoring invalid persisted AI Session");
                continue;
            };
            let Some(session) = persistence::decode_persisted_session(&value) else {
                tracing::warn!(path = %path.display(), "ignoring invalid persisted AI Session");
                continue;
            };
            if session.id != expected_id || !is_safe_session_id(&session.id) {
                continue;
            }
            if is_ai_session_side_chat_lineage(session.lineage.as_ref()) {
                // Side chats never survive a runtime restart, including files
                // written by an interrupted upgrade from an older process.
                let _ = std::fs::remove_file(&path);
                continue;
            }
            sessions.insert(session.id.clone(), session);
        }
    }
}

fn insert_optional(map: &mut Map<String, Value>, key: &str, value: Option<impl Serialize>) {
    if let Some(value) = value {
        if let Ok(value) = serde_json::to_value(value) {
            map.insert(key.to_string(), value);
        }
    }
}

fn session_identity_key(session: &AiSession) -> String {
    if let Some(provider_session_id) = session.provider_session_id.as_deref() {
        return format!("{}:provider:{provider_session_id}", session.agent);
    }
    if let Some(app_session_id) = session.app_session_id.as_deref() {
        return format!("{}:app:{app_session_id}", session.agent);
    }
    if let Some(transcript_path) = session.transcript_path.as_deref() {
        return format!("{}:transcript:{transcript_path}", session.agent);
    }
    format!("{}:id:{}", session.agent, session.id)
}

fn better_canonical_session(candidate: &AiSession, existing: &AiSession) -> bool {
    let score = |session: &AiSession| {
        u64::from(session.user_prompt.is_some())
            + u64::from(session.summary.is_some())
            + u64::from(session.last_message.is_some())
            + session.turns.as_ref().map(Vec::len).unwrap_or_default() as u64
    };
    let candidate_score = score(candidate);
    let existing_score = score(existing);
    if candidate_score != existing_score {
        return candidate_score > existing_score;
    }
    candidate.updated_at >= existing.updated_at
}

fn normalize_queue(session: &mut AiSession) {
    session.queue.items.retain(queue_item_is_valid);
    session.queue.items.truncate(100);
    session.queue.items.sort_by_key(queue_status_rank);
}

fn queue_item_is_valid(item: &Value) -> bool {
    ["id", "message", "createdAt", "updatedAt"]
        .iter()
        .all(|field| item.get(field).and_then(Value::as_str).is_some())
}

fn queue_status_rank(item: &Value) -> u8 {
    match item.get("status").and_then(Value::as_str) {
        Some("sending") => 0,
        Some("queued") => 1,
        _ => 2,
    }
}

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub(crate) fn compact_text(value: &str, max: usize) -> String {
    let text = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.encode_utf16().count() <= max {
        return text;
    }
    let budget = max.saturating_sub(3);
    let mut used = 0;
    let mut truncated = String::new();
    for character in text.chars() {
        let width = character.len_utf16();
        if used + width > budget {
            break;
        }
        used += width;
        truncated.push(character);
    }
    truncated.push_str("...");
    truncated
}

fn is_meaningful_turn(turn: &Value) -> bool {
    [
        "userPrompt",
        "goalTriggerObjective",
        "lastMessage",
        "summary",
    ]
    .iter()
    .any(|field| {
        turn.get(*field)
            .and_then(Value::as_str)
            .is_some_and(|value| !value.trim().is_empty())
    }) || turn
        .get("contextCompactions")
        .and_then(Value::as_array)
        .is_some_and(|items| !items.is_empty())
        || turn
            .get("userMessages")
            .and_then(Value::as_array)
            .is_some_and(|items| {
                items.iter().any(|message| {
                    message
                        .get("text")
                        .and_then(Value::as_str)
                        .is_some_and(|text| !text.trim().is_empty())
                        || message
                            .get("attachments")
                            .and_then(Value::as_array)
                            .is_some_and(|attachments| !attachments.is_empty())
                })
            })
}

fn turn_body_revision(turn: &Value) -> String {
    let mut body = turn.clone();
    if let Some(object) = body.as_object_mut() {
        object.remove("observedAt");
        object.remove("snapshotVersion");
        object.remove("revision");
    }
    revision_hash(&body)
}

fn revision_hash(value: &Value) -> String {
    let canonical = serde_json::to_vec(&canonical_value(value)).unwrap_or_default();
    URL_SAFE_NO_PAD.encode(Sha256::digest(canonical))[..22].to_string()
}

fn canonical_value(value: &Value) -> Value {
    let mut canonical = value.clone();
    canonical.sort_all_objects();
    canonical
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

fn is_safe_session_id(id: &str) -> bool {
    !id.is_empty()
        && id != "."
        && id != ".."
        && !id.contains('/')
        && !id.contains('\\')
        && !id.contains('\0')
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn turn_revisions_ignore_nested_object_key_order() {
        let first: Value =
            serde_json::from_str(r#"{"userMessages":[{"text":"hello","id":"m1"}],"id":"t1"}"#)
                .expect("first");
        let reordered: Value =
            serde_json::from_str(r#"{"id":"t1","userMessages":[{"id":"m1","text":"hello"}]}"#)
                .expect("reordered");
        assert_eq!(turn_body_revision(&first), turn_body_revision(&reordered));
        let mut changed = reordered;
        changed["userMessages"][0]["text"] = json!("changed");
        assert_ne!(turn_body_revision(&first), turn_body_revision(&changed));
    }

    #[test]
    fn compact_text_uses_utf16_code_unit_limits() {
        let compacted = compact_text("😀😀😀", 5);
        assert_eq!(compacted, "😀...");
        assert_eq!(compacted.encode_utf16().count(), 5);
    }

    fn session(id: &str, app_session_id: Option<&str>, status: &str) -> AiSession {
        AiSession {
            id: id.to_string(),
            agent: "codex".to_string(),
            creation_source: if app_session_id.is_some() {
                "app-session"
            } else {
                "ai-session"
            }
            .to_string(),
            app_session_id: app_session_id.map(ToString::to_string),
            app_id: None,
            provider_session_id: Some(format!("provider-{id}")),
            lineage: None,
            provider_meta: None,
            model_selection: None,
            reasoning_effort: None,
            story_id: None,
            color_tags: None,
            pinned: false,
            app_binding_keys: None,
            actions: None,
            active_turn_id: None,
            title: Some("Example".to_string()),
            cwd: Some("/workspace".to_string()),
            cwd_folder_id: None,
            user_prompt: None,
            turns: None,
            status: status.to_string(),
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
            unread: false,
            next_input_suggestion: None,
            next_input_suggestion_error: None,
        }
    }

    fn side_chat_session(id: &str, parent_provider_session_id: &str) -> AiSession {
        let mut session = session(id, None, "idle");
        session.phase = "unknown".to_string();
        session.active_turn_id = None;
        session.provider_session_id = Some(format!("provider-{id}"));
        session.lineage = Some(json!({
            "kind": "side-chat",
            "parentProviderSessionId": parent_provider_session_id,
        }));
        session.actions = Some(json!({
            "sideChat": { "ephemeral": true },
            "fork": true,
            "rename": true,
            "openApp": true,
        }));
        session
    }

    #[test]
    fn side_chat_summary_exposes_only_its_runtime_actions() {
        let mut root = session("ses_0000000000001", None, "idle");
        root.phase = "unknown".to_string();
        root.actions = Some(json!({
            "sideChat": { "ephemeral": true },
            "fork": true,
        }));
        let root_actions = root.summary().actions.expect("root actions");
        assert_eq!(root_actions["sideChat"], json!({ "ephemeral": true }));
        assert_eq!(root_actions["fork"], true);

        let side = side_chat_session("ses_0000000000002", "provider-ses_0000000000001");
        let side_actions = side.summary().actions.expect("side-chat actions");
        assert_eq!(side_actions["send"], true);
        assert_eq!(side_actions["interrupt"], false);
        assert_eq!(side_actions["approval"], false);
        assert_eq!(side_actions["close"], true);
        for unsupported in ["sideChat", "fork", "rename", "openApp"] {
            assert!(
                side_actions.get(unsupported).is_none(),
                "{unsupported} must not be exposed on a side chat"
            );
        }
    }

    #[test]
    fn color_tags_merge_by_color_and_survive_refresh_restart_and_history() {
        use AiSessionColorTagDisposition::{Unchanged, Updated};
        use AiSessionTagColor::{Green, Red};

        let root = tempfile::tempdir().expect("tempdir");
        let directory = root.path().join("sessions");
        let runtime = AiSessionRuntime::new("test", Some(directory.clone()));
        let original = session("ses_0000000000001", None, "idle");
        let id = original.id.as_str();
        runtime.save(original.clone()).expect("save");
        std::thread::scope(|scope| {
            let green = scope.spawn(|| runtime.set_color_tag(id, Green, true));
            let red = scope.spawn(|| runtime.set_color_tag(id, Red, true));
            assert_eq!(green.join().unwrap().unwrap().disposition, Updated);
            assert_eq!(red.join().unwrap().unwrap().disposition, Updated);
        });
        let revision = runtime.revision();
        assert_eq!(
            runtime.set_color_tag(id, Red, true).unwrap().disposition,
            Unchanged
        );
        assert_eq!(runtime.revision(), revision);
        let frozen = runtime.freeze_color_tags(vec![id.to_string()]);
        assert!(matches!(
            runtime.set_color_tag(id, Red, false),
            Err(AiSessionStoreError::ColorTagsUnavailable)
        ));
        drop(frozen);
        let committed = runtime.save(original.clone()).expect("provider refresh");
        assert_eq!(committed.updated_at, original.updated_at);
        assert_eq!(committed.color_tags, Some(vec![Red, Green]));
        let restarted = AiSessionRuntime::new("test", Some(directory));
        assert_eq!(
            restarted.get(id).unwrap().color_tags,
            Some(vec![Red, Green])
        );
        let item =
            AiSessionHistoryStore::from_session(&committed, original.updated_at.clone()).unwrap();
        assert_eq!(item.color_tags, Some(vec![Red, Green]));
        assert_eq!(
            restarted.set_color_tag(id, Red, false).unwrap().disposition,
            Updated
        );
        assert_eq!(
            restarted
                .set_color_tag(id, Green, false)
                .unwrap()
                .disposition,
            Updated
        );
        assert_eq!(
            restarted.get(id).unwrap().summary().color_tags,
            Some(vec![])
        );
    }

    #[test]
    fn pins_are_story_root_only_and_survive_refresh_restart_and_history() {
        use AiSessionPinDisposition::{Unchanged, Updated};

        let root = tempfile::tempdir().expect("tempdir");
        let directory = root.path().join("sessions");
        let runtime = AiSessionRuntime::new("test", Some(directory.clone()));
        let mut eligible = session("ses_0000000000001", None, "idle");
        eligible.story_id = Some("story_1".to_string());
        let id = eligible.id.clone();
        runtime.save(eligible.clone()).expect("save");
        let updated_at = runtime.get(&id).unwrap().updated_at;
        assert_eq!(
            runtime.get(&id).unwrap().summary().actions.unwrap()["setPinned"],
            true
        );

        assert_eq!(runtime.set_pinned(&id, true).unwrap().disposition, Updated);
        assert_eq!(
            runtime.set_pinned(&id, true).unwrap().disposition,
            Unchanged
        );
        assert_eq!(runtime.get(&id).unwrap().updated_at, updated_at);
        assert!(runtime.get(&id).unwrap().summary().pinned);
        assert_eq!(runtime.save(eligible.clone()).unwrap().pinned, true);

        let frozen = runtime.freeze_pinned(vec![id.clone()]);
        assert!(matches!(
            runtime.set_pinned(&id, false),
            Err(AiSessionStoreError::PinnedUnavailable)
        ));
        drop(frozen);

        let committed = runtime.get(&id).unwrap();
        let item = AiSessionHistoryStore::from_session(&committed, updated_at.clone()).unwrap();
        assert!(item.pinned);
        assert!(AiSession::from_history_item(&item, Some(&committed), None, None).pinned);
        let restarted = AiSessionRuntime::new("test", Some(directory));
        assert!(restarted.get(&id).unwrap().pinned);

        let rebound = runtime
            .update(&id, |session| {
                session.story_id = Some("story_2".to_string());
                Ok(true)
            })
            .unwrap();
        assert!(!rebound.pinned);
        assert_eq!(runtime.set_pinned(&id, true).unwrap().disposition, Updated);

        let direct = session("ses_0000000000002", None, "idle");
        runtime.save(direct.clone()).expect("save direct");
        assert!(matches!(
            runtime.set_pinned(&direct.id, true),
            Err(AiSessionStoreError::PinnedUnavailable)
        ));
    }

    #[test]
    fn ephemeral_side_chats_are_process_local_and_removed_on_restart() {
        let root = tempfile::tempdir().expect("tempdir");
        let sessions_dir = root.path().join("sessions");
        let runtime = AiSessionRuntime::new("test", Some(sessions_dir.clone()));
        let parent = session("ses_0000000000001", None, "idle");
        let side = side_chat_session("ses_0000000000002", "provider-ses_0000000000001");
        runtime.save(parent.clone()).expect("save parent");
        runtime.save(side.clone()).expect("save side chat");

        assert!(sessions_dir.join("ses_0000000000001.json").is_file());
        assert!(!sessions_dir.join("ses_0000000000002.json").exists());
        assert_eq!(
            runtime
                .root_sessions()
                .into_iter()
                .map(|session| session.id)
                .collect::<Vec<_>>(),
            vec![parent.id.clone()]
        );
        assert_eq!(
            runtime
                .side_chats_for_parent(&parent.id)
                .into_iter()
                .map(|session| session.id)
                .collect::<Vec<_>>(),
            vec![side.id.clone()]
        );

        let stale_path = sessions_dir.join("ses_0000000000002.json");
        std::fs::write(
            &stale_path,
            serde_json::to_vec_pretty(&side).expect("serialize stale side chat"),
        )
        .expect("write stale side chat");
        let restarted = AiSessionRuntime::new("test", Some(sessions_dir));
        assert!(restarted.get(&parent.id).is_some());
        assert!(restarted.get(&side.id).is_none());
        assert!(!stale_path.exists());
    }

    #[test]
    fn session_json_omits_an_absent_next_input_error() {
        let mut session = session("ses_0000000000003", None, "idle");
        let clear = serde_json::to_value(&session).expect("session");
        assert!(clear.get("nextInputSuggestionError").is_none());

        session.next_input_suggestion_error = Some(AiSessionNextInputSuggestionError {
            code: Some("AI_SESSION_NEXT_INPUT_GENERATION_FAILED".to_string()),
            message: "model failed".to_string(),
            turn_id: "turn_1".to_string(),
            generated_at: "2026-11-25T00:00:31.000Z".to_string(),
        });
        let failed = serde_json::to_value(&session).expect("session");
        assert_eq!(
            failed["nextInputSuggestionError"]["message"],
            "model failed"
        );
    }

    #[test]
    fn bound_snapshot_counts_authoritative_sessions() {
        let runtime = AiSessionRuntime::default();
        runtime
            .save(session("ses_0000000000001", None, "running"))
            .expect("save");
        runtime
            .save(session(
                "ses_0000000000002",
                Some("aps_0000000000001"),
                "waiting",
            ))
            .expect("save");
        let snapshot = runtime.bound_snapshot(&["aps_0000000000001".to_string()]);
        assert_eq!(snapshot.running_count, 1);
        assert_eq!(snapshot.waiting_count, 1);
        assert_eq!(snapshot.sessions.len(), 2);

        let unbound = runtime.bound_snapshot(&[]);
        assert_eq!(unbound.sessions.len(), 1);
        assert_eq!(unbound.sessions[0].id, "ses_0000000000001");
    }

    #[test]
    fn persistence_status_tracks_write_failures_and_recovery() {
        let root = tempfile::tempdir().expect("tempdir");
        let persistence_dir = root.path().join("sessions");
        std::fs::write(&persistence_dir, b"not a directory").expect("blocked persistence path");
        let runtime = AiSessionRuntime::new("test", Some(persistence_dir.clone()));
        assert_eq!(
            runtime.persistence_snapshot(),
            AiSessionPersistenceStatus::default()
        );
        assert!(runtime
            .save(session("ses_0000000000002", None, "running"))
            .is_err());
        let failed = runtime.persistence_snapshot();
        assert!(failed.degraded);
        assert_eq!(failed.failure_count, 1);
        assert_eq!(failed.recovered_at, None);

        std::fs::remove_file(&persistence_dir).expect("remove blocker");
        std::fs::create_dir(&persistence_dir).expect("create persistence directory");
        runtime
            .save(session("ses_0000000000002", None, "running"))
            .expect("recovered save");
        let recovered = runtime.persistence_snapshot();
        assert!(!recovered.degraded);
        assert_eq!(recovered.failure_count, 1);
        assert!(recovered.recovered_at.is_some());
    }

    #[test]
    fn summary_actions_fill_the_node_defaults_from_the_effective_session_state() {
        let mut session = session("ses_0000000000004", None, "waiting");
        session.phase = "approval".to_string();
        session.actions = Some(json!({ "fork": false, "close": true }));

        let actions = session.summary().actions.expect("actions");
        assert_eq!(actions["send"], true);
        assert_eq!(actions["interrupt"], true);
        assert_eq!(actions["approval"], true);
        assert_eq!(actions["fork"], false);
        assert_eq!(actions["rename"], false);
        assert_eq!(actions["openApp"], true);
        assert_eq!(actions["close"], true);

        session.app_session_id = Some("aps_0000000000004".to_string());
        session.actions = Some(json!({ "send": false, "interrupt": false }));
        session.status = "idle".to_string();
        let actions = session.summary().actions.expect("actions");
        assert_eq!(actions["send"], false);
        assert_eq!(actions["interrupt"], false);
        assert_eq!(actions["approval"], false);
        assert_eq!(actions["openApp"], false);
        assert_eq!(actions["close"], true);
    }

    #[test]
    fn active_turn_is_indexed_before_its_first_message() {
        let mut current = session("session", None, "running");
        current.turns = Some(vec![
            json!({"id": "previous", "status": "completed", "lastMessage": "done"}),
            json!({"id": "empty", "status": "completed"}),
            json!({"id": "next", "providerTurnId": "provider-next", "status": "running"}),
        ]);
        let initial = current.turns_revision();
        assert_eq!(current.conversation_turns().len(), 1);
        for active in ["next", "provider-next"] {
            current.active_turn_id = Some(active.to_string());
            let summary = current.summary();
            assert_ne!(current.turns_revision(), initial);
            assert_eq!(summary.turn_count, Some(2));
            assert_eq!(summary.latest_turn_ref.unwrap().id, "next");
            assert_eq!(current.conversation_turns()[1]["id"], "next");
        }
    }

    #[test]
    fn attachment_only_user_messages_form_a_meaningful_turn() {
        assert!(is_meaningful_turn(&json!({
            "id": "turn_image",
            "userMessages": [{
                "id": "message_image",
                "text": "",
                "attachments": [{ "id": "image", "kind": "image" }]
            }]
        })));
        assert!(!is_meaningful_turn(&json!({
            "id": "turn_empty",
            "userMessages": [{ "id": "message_empty", "text": "", "attachments": [] }]
        })));
    }

    #[test]
    fn persisted_node_records_are_sanitized_without_leaking_unknown_fields() {
        let root = tempfile::tempdir().expect("tempdir");
        let record = json!({
            "id": "ses_0000000000003",
            "agent": "codex",
            "creationSource": "ai-session",
            "providerSessionId": "thread-1",
            "status": "idle",
            "phase": "unknown",
            "startedAt": "2026-11-02T00:00:00.000Z",
            "updatedAt": "2026-11-02T00:01:00.000Z",
            "counters": { "toolCalls": 2, "edits": 1, "approvals": 0 },
            "queue": { "revision": 0, "pendingCount": 0, "items": [] },
            "transcriptPath": "/tmp/transcript.jsonl",
            "futureField": { "opaque": true }
        });
        std::fs::write(
            root.path().join("ses_0000000000003.json"),
            serde_json::to_vec_pretty(&record).expect("json"),
        )
        .expect("write");
        let runtime = AiSessionRuntime::new("ins_1", Some(root.path().to_path_buf()));
        let loaded = runtime.get("ses_0000000000003").expect("session");
        let summary = serde_json::to_value(loaded.summary()).expect("summary");
        assert!(summary.get("futureField").is_none());
        assert!(summary.get("transcriptPath").is_none());
        assert!(summary.get("counters").is_none());
        assert!(summary.get("completedAt").is_none());

        runtime
            .rename("ses_0000000000003", "Renamed", None)
            .expect("rename");
        let persisted: Value = serde_json::from_slice(
            &std::fs::read(root.path().join("ses_0000000000003.json")).expect("read"),
        )
        .expect("persisted json");
        assert_eq!(persisted["title"], "Renamed");
        assert!(persisted.get("futureField").is_none());
        assert_eq!(persisted["transcriptPath"], "/tmp/transcript.jsonl");
    }

    #[test]
    fn heartbeat_summary_is_bounded_and_revisioned() {
        let runtime = AiSessionRuntime::default();
        let mut initial = session("ses_0000000000005", None, "waiting");
        initial.app_binding_keys = Some(vec![
            "one".to_string(),
            "two".to_string(),
            "three".to_string(),
            "four".to_string(),
        ]);
        initial.turns = Some(vec![
            json!({
                "id": "turn-1",
                "userPrompt": "first prompt",
                "startedAt": "2026-11-02T00:00:00.000Z",
                "status": "completed"
            }),
            json!({
                "id": "turn-2",
                "userPrompt": "latest prompt",
                "userMessages": [{ "text": "not in the summary" }],
                "startedAt": "2026-11-02T00:01:00.000Z",
                "status": "running"
            }),
        ]);
        initial.queue.items = vec![json!({
            "id": "queue-1",
            "message": "queued",
            "status": "queued",
            "createdAt": "2026-11-02T00:01:00.000Z",
            "updatedAt": "2026-11-02T00:01:00.000Z"
        })];
        let saved = runtime.save(initial).expect("save");
        let summary = saved.summary();
        assert_eq!(summary.turns, None);
        assert_eq!(summary.turn_count, Some(2));
        assert_eq!(summary.sub_agent_count, Some(0));
        assert_eq!(summary.app_binding_keys.as_ref().map(Vec::len), Some(3));
        assert!(summary
            .detail_revision
            .as_deref()
            .is_some_and(|value| value.len() == 22));
        assert!(summary
            .turns_revision
            .as_deref()
            .is_some_and(|value| value.len() == 22));
        assert_eq!(
            summary
                .latest_turn_ref
                .as_ref()
                .map(|value| value.id.as_str()),
            Some("turn-2")
        );
        assert!(summary
            .latest_turn_ref
            .as_ref()
            .is_some_and(|value| value.body_revision.len() == 22));
        assert_eq!(
            summary.last_user_message_at.as_deref(),
            Some("2026-11-02T00:01:00.000Z")
        );
        assert_eq!(summary.queue.pending_count, 1);
        assert!(summary.queue.items.is_empty());
    }

    #[test]
    fn summary_prefers_retained_trigger_prompt_over_provider_echo() {
        let runtime = AiSessionRuntime::default();
        let mut initial = session("ses_0000000000008", None, "idle");
        let echoed = "[Trigger context - application metadata]\n\n请只回复：TRIGGER_OK";
        initial.user_prompt = Some(echoed.to_string());
        initial.turns = Some(vec![json!({
            "id": "turn-trigger",
            "userPrompt": echoed,
            "userMessages": [{
                "id": "message-trigger",
                "text": "请只回复：TRIGGER_OK",
                "attachments": [],
                "trigger": {
                    "name": "109触发器上下文验收",
                    "triggerId": "stg_summary",
                    "sourceType": "manual",
                    "eventSummary": "Echo test"
                }
            }],
            "startedAt": "2026-12-18T00:00:00.000Z",
            "updatedAt": "2026-12-18T00:00:01.000Z",
            "status": "completed"
        })]);

        let saved = runtime.save(initial).expect("save");
        assert_eq!(
            saved.summary().user_prompt.as_deref(),
            Some("请只回复：TRIGGER_OK")
        );
    }

    #[test]
    fn queue_normalization_enforces_the_protocol_limit_and_status_order() {
        let runtime = AiSessionRuntime::default();
        let mut initial = session("ses_0000000000006", None, "running");
        initial.queue.items = (0..100)
            .map(|index| {
                json!({
                    "id": format!("aiq_{index:020}"),
                    "message": format!("queued {index}"),
                    "status": if index == 99 { "sending" } else { "queued" },
                    "createdAt": "2026-11-02T00:00:00.000Z",
                    "updatedAt": "2026-11-02T00:00:00.000Z"
                })
            })
            .collect();
        runtime.save(initial).expect("save");
        let revision = runtime.queue("ses_0000000000006").expect("queue").revision;
        assert!(runtime
            .enqueue_message(
                "ses_0000000000006",
                "one too many",
                Vec::new(),
                Vec::new(),
                None,
                None,
            )
            .expect("queue result")
            .is_none());
        let queue = runtime.queue("ses_0000000000006").expect("queue");
        assert_eq!(queue.items.len(), 100);
        assert_eq!(queue.revision, revision);

        let mut ordering = session("ses_0000000000007", None, "running");
        ordering.queue.items = vec![
            json!({
                "id": "aiq_failed",
                "message": "failed",
                "status": "failed",
                "createdAt": "2026-11-02T00:00:00.000Z",
                "updatedAt": "2026-11-02T00:00:00.000Z"
            }),
            json!({
                "id": "aiq_queued",
                "message": "queued",
                "status": "queued",
                "createdAt": "2026-11-02T00:00:00.000Z",
                "updatedAt": "2026-11-02T00:00:00.000Z"
            }),
            json!({ "id": "invalid" }),
        ];
        runtime.save(ordering).expect("save ordering");
        let queued = runtime
            .enqueue_message(
                "ses_0000000000007",
                "new",
                Vec::new(),
                Vec::new(),
                None,
                None,
            )
            .expect("queue")
            .expect("queued");
        let statuses = queued
            .session
            .queue
            .items
            .iter()
            .filter_map(|item| item["status"].as_str())
            .collect::<Vec<_>>();
        assert_eq!(statuses, vec!["queued", "queued", "failed"]);
    }

    #[test]
    fn read_and_rename_use_the_single_writer_revision() {
        let runtime = AiSessionRuntime::default();
        let mut initial = session("ses_0000000000004", None, "idle");
        initial.unread = true;
        runtime.save(initial).expect("save");
        assert_eq!(runtime.revision(), 1);
        let read = runtime.mark_read("ses_0000000000004").expect("read");
        assert!(!read.unread);
        assert_eq!(runtime.revision(), 2);
        let renamed = runtime
            .rename("ses_0000000000004", "New title", Some("Example"))
            .expect("rename");
        assert_eq!(renamed.title.as_deref(), Some("New title"));
        assert_eq!(runtime.revision(), 3);
        assert!(matches!(
            runtime.rename("ses_0000000000004", "Blocked", Some("stale")),
            Err(AiSessionStoreError::TitleConflict)
        ));
    }

    #[test]
    fn read_and_unread_preserve_updated_at_and_are_idempotent() {
        let runtime = AiSessionRuntime::default();
        let mut initial = session("ses_0000000000005", None, "idle");
        initial.unread = true;
        runtime.save(initial).expect("save");
        let before = runtime.get("ses_0000000000005").expect("session");

        let read = runtime.mark_read("ses_0000000000005").expect("read");
        assert!(!read.unread);
        assert_eq!(read.updated_at, before.updated_at);
        let read_again = runtime.mark_read("ses_0000000000005").expect("read again");
        assert!(!read_again.unread);
        assert_eq!(read_again.updated_at, before.updated_at);

        let unread = runtime.mark_unread("ses_0000000000005").expect("unread");
        assert!(unread.unread);
        assert_eq!(unread.updated_at, before.updated_at);
        let unread_again = runtime
            .mark_unread("ses_0000000000005")
            .expect("unread again");
        assert!(unread_again.unread);
        assert_eq!(unread_again.updated_at, before.updated_at);
        assert!(matches!(
            runtime.mark_unread("ses_missing"),
            Err(AiSessionStoreError::NotFound)
        ));
    }

    #[test]
    fn explicit_remove_tracks_session_ids_until_taken_or_resaved() {
        let runtime = AiSessionRuntime::default();
        runtime
            .save(session("ses_0000000000008", None, "idle"))
            .expect("save");
        assert!(runtime.take_removed_session_ids().is_empty());

        assert!(runtime
            .remove("ses_0000000000008")
            .expect("remove")
            .is_some());
        assert_eq!(
            runtime.take_removed_session_ids(),
            vec!["ses_0000000000008".to_string()]
        );
        assert!(runtime.take_removed_session_ids().is_empty());

        runtime
            .save(session("ses_0000000000008", None, "idle"))
            .expect("resave");
        assert!(runtime
            .remove("ses_0000000000008")
            .expect("remove again")
            .is_some());
        runtime
            .save(session("ses_0000000000008", None, "idle"))
            .expect("save after removal before take");
        assert!(runtime.take_removed_session_ids().is_empty());
    }

    #[test]
    fn failed_remove_preserves_memory_and_revision_without_tracking_removal() {
        let directory = tempfile::tempdir().expect("tempdir");
        let runtime = AiSessionRuntime::new("test", Some(directory.path().to_path_buf()));
        runtime
            .save(session("ses_0000000000009", None, "idle"))
            .expect("save");
        let revision = runtime.revision();
        let persisted = directory.path().join("ses_0000000000009.json");
        std::fs::remove_file(&persisted).expect("remove persisted file");
        std::fs::create_dir(&persisted).expect("replace file with directory");

        assert!(matches!(
            runtime.remove("ses_0000000000009"),
            Err(AiSessionStoreError::Io(_))
        ));
        assert!(runtime.get("ses_0000000000009").is_some());
        assert_eq!(runtime.revision(), revision);
        assert!(runtime.take_removed_session_ids().is_empty());
    }
}

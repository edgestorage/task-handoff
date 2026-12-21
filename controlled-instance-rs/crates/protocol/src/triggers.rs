use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

pub const MAX_TRIGGER_RECENT_RUNS: usize = 100;
pub const TRIGGER_SNAPSHOT_RECENT_RUNS: usize = 20;

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TriggerScheduleKind {
    #[default]
    Interval,
    Daily,
    Weekly,
    Once,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TriggerAiSessionStatus {
    Running,
    Waiting,
    Idle,
    Failed,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TriggerAiSessionPhase {
    Thinking,
    Tool,
    Editing,
    Approval,
    Responding,
    Unknown,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TriggerAiSessionEvent {
    Status,
    Message,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum TriggerSource {
    Schedule {
        #[serde(default)]
        schedule_kind: TriggerScheduleKind,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        interval_ms: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        time_of_day: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        timezone: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        weekdays: Option<Vec<u8>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        at: Option<String>,
    },
    FileChange {
        roots: Vec<String>,
        globs: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ignore: Option<Vec<String>>,
        #[serde(default = "default_file_debounce_ms")]
        debounce_ms: u64,
    },
    AiSession {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        statuses: Option<Vec<TriggerAiSessionStatus>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        phases: Option<Vec<TriggerAiSessionPhase>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        events: Option<Vec<TriggerAiSessionEvent>>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TriggerScheduleWire {
    #[serde(rename = "type")]
    source_type: String,
    #[serde(default)]
    schedule_kind: TriggerScheduleKind,
    #[serde(
        default,
        deserialize_with = "crate::json_number::deserialize_optional_u64"
    )]
    interval_ms: Option<u64>,
    #[serde(default)]
    time_of_day: Option<String>,
    #[serde(default)]
    timezone: Option<String>,
    #[serde(default)]
    weekdays: Option<Vec<u8>>,
    #[serde(default)]
    at: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TriggerFileChangeWire {
    #[serde(rename = "type")]
    source_type: String,
    roots: Vec<String>,
    globs: Vec<String>,
    #[serde(default)]
    ignore: Option<Vec<String>>,
    #[serde(
        default = "default_file_debounce_ms",
        deserialize_with = "crate::json_number::deserialize_u64"
    )]
    debounce_ms: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TriggerAiSessionWire {
    #[serde(rename = "type")]
    source_type: String,
    #[serde(default)]
    agent: Option<String>,
    #[serde(default)]
    statuses: Option<Vec<TriggerAiSessionStatus>>,
    #[serde(default)]
    phases: Option<Vec<TriggerAiSessionPhase>>,
    #[serde(default)]
    events: Option<Vec<TriggerAiSessionEvent>>,
}

impl<'de> Deserialize<'de> for TriggerSource {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let value = Value::deserialize(deserializer)?;
        let source_type = value
            .get("type")
            .and_then(Value::as_str)
            .ok_or_else(|| serde::de::Error::custom("trigger source type is required"))?;
        match source_type {
            "schedule" => {
                let wire =
                    TriggerScheduleWire::deserialize(value).map_err(serde::de::Error::custom)?;
                if wire.source_type != "schedule" {
                    return Err(serde::de::Error::custom("trigger source type is invalid"));
                }
                Ok(Self::Schedule {
                    schedule_kind: wire.schedule_kind,
                    interval_ms: wire.interval_ms,
                    time_of_day: wire.time_of_day,
                    timezone: wire.timezone,
                    weekdays: wire.weekdays,
                    at: wire.at,
                })
            }
            "file-change" => {
                let wire =
                    TriggerFileChangeWire::deserialize(value).map_err(serde::de::Error::custom)?;
                if wire.source_type != "file-change" {
                    return Err(serde::de::Error::custom("trigger source type is invalid"));
                }
                Ok(Self::FileChange {
                    roots: wire.roots,
                    globs: wire.globs,
                    ignore: wire.ignore,
                    debounce_ms: wire.debounce_ms,
                })
            }
            "ai-session" => {
                let wire =
                    TriggerAiSessionWire::deserialize(value).map_err(serde::de::Error::custom)?;
                if wire.source_type != "ai-session" {
                    return Err(serde::de::Error::custom("trigger source type is invalid"));
                }
                Ok(Self::AiSession {
                    agent: wire.agent,
                    statuses: wire.statuses,
                    phases: wire.phases,
                    events: wire.events,
                })
            }
            _ => Err(serde::de::Error::custom("trigger source type is invalid")),
        }
    }
}

fn default_file_debounce_ms() -> u64 {
    1_500
}

impl TriggerSource {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Schedule { .. } => "schedule",
            Self::FileChange { .. } => "file-change",
            Self::AiSession { .. } => "ai-session",
        }
    }

    pub fn schedule_summary(&self) -> Option<String> {
        let Self::Schedule {
            schedule_kind,
            interval_ms,
            time_of_day,
            timezone,
            weekdays,
            at,
        } = self
        else {
            return None;
        };
        Some(match schedule_kind {
            TriggerScheduleKind::Interval => {
                format!("Interval {}ms", interval_ms.unwrap_or_default())
            }
            TriggerScheduleKind::Daily => format!(
                "Daily at {} {}",
                time_of_day.as_deref().unwrap_or_default(),
                timezone.as_deref().unwrap_or_default()
            ),
            TriggerScheduleKind::Weekly => format!(
                "Weekly on {} at {} {}",
                weekdays
                    .as_ref()
                    .map(|values| values
                        .iter()
                        .map(u8::to_string)
                        .collect::<Vec<_>>()
                        .join(","))
                    .unwrap_or_default(),
                time_of_day.as_deref().unwrap_or_default(),
                timezone.as_deref().unwrap_or_default()
            ),
            TriggerScheduleKind::Once => format!("Once at {}", at.as_deref().unwrap_or_default()),
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerAction {
    pub prompt_template: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TriggerWhenBusy {
    Skip,
    Queue,
    Steer,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerPolicy {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cooldown_ms: Option<u64>,
    // Compatibility window from the first stable release containing
    // target-session busy semantics (V, v0.0.78): the UI and new requests stop
    // reading/sending maxConcurrentRuns immediately, while protocol, storage,
    // and definition-hash inputs keep it through at least V+1. Remove no
    // earlier than V+2 (v0.0.80), or the first stable release after the support
    // matrix drops the last legacy-semantics instance/client, together with a
    // one-time definition-hash migration. It must not be treated as permanent.
    #[serde(default = "default_max_concurrent_runs")]
    pub max_concurrent_runs: u8,
    #[serde(default = "default_when_busy")]
    pub when_busy: TriggerWhenBusy,
}

impl Default for TriggerPolicy {
    fn default() -> Self {
        Self {
            cooldown_ms: None,
            max_concurrent_runs: default_max_concurrent_runs(),
            when_busy: default_when_busy(),
        }
    }
}

fn default_max_concurrent_runs() -> u8 {
    1
}

fn default_when_busy() -> TriggerWhenBusy {
    TriggerWhenBusy::Skip
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerConfig {
    pub config_hash: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub source: TriggerSource,
    pub action: TriggerAction,
    #[serde(default)]
    pub policy: TriggerPolicy,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerTarget {
    #[serde(rename = "type")]
    pub target_type: String,
    pub ai_session_id: String,
}

impl TriggerTarget {
    pub fn ai_session(ai_session_id: impl Into<String>) -> Self {
        Self {
            target_type: "ai-session".to_string(),
            ai_session_id: ai_session_id.into(),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum TriggerDeploymentOrigin {
    ControlPlane,
    #[default]
    ControlledInstance,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerDeployment {
    pub config_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deployment_id: Option<String>,
    pub instance_id: String,
    #[serde(default)]
    pub origin: TriggerDeploymentOrigin,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    pub target: TriggerTarget,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_name: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

fn default_enabled() -> bool {
    true
}

impl TriggerDeployment {
    pub fn key(&self) -> &str {
        self.deployment_id
            .as_deref()
            .unwrap_or(self.config_hash.as_str())
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TriggerRuntimeStatus {
    #[default]
    Idle,
    Running,
    Disabled,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerRuntimeState {
    pub config_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deployment_id: Option<String>,
    pub instance_id: String,
    #[serde(default)]
    pub status: TriggerRuntimeStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_triggered_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_completed_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_skipped_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    #[serde(default)]
    pub run_count: u64,
    #[serde(default)]
    pub skipped_count: u64,
}

impl TriggerRuntimeState {
    pub fn key(&self) -> &str {
        self.deployment_id
            .as_deref()
            .unwrap_or(self.config_hash.as_str())
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum TriggerEventType {
    Manual,
    Schedule,
    FileChange,
    AiSession,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TriggerRunStatus {
    Started,
    Completed,
    Failed,
    Skipped,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerRun {
    pub id: String,
    pub config_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deployment_id: Option<String>,
    pub instance_id: String,
    pub event_type: TriggerEventType,
    pub status: TriggerRunStatus,
    pub target: TriggerTarget,
    pub prompt_preview: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub started_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerIndex {
    #[serde(default = "default_schema_version")]
    pub schema_version: u8,
    #[serde(default)]
    pub revision: u64,
    #[serde(default)]
    pub configs: Vec<TriggerConfig>,
    #[serde(default)]
    pub deployments: Vec<TriggerDeployment>,
    #[serde(default)]
    pub runtime: Vec<TriggerRuntimeState>,
    #[serde(default)]
    pub recent_runs: Vec<TriggerRun>,
    #[serde(default)]
    pub active_session_trigger_session_ids: Vec<String>,
}

fn default_schema_version() -> u8 {
    1
}

impl Default for TriggerIndex {
    fn default() -> Self {
        Self {
            schema_version: default_schema_version(),
            revision: 0,
            configs: Vec::new(),
            deployments: Vec::new(),
            runtime: Vec::new(),
            recent_runs: Vec::new(),
            active_session_trigger_session_ids: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerEntry {
    pub config: TriggerConfig,
    pub deployments: Vec<TriggerDeployment>,
    pub runtime: Vec<TriggerRuntimeState>,
    pub recent_runs: Vec<TriggerRun>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerMutationResult {
    pub config: TriggerConfig,
    pub deployment: TriggerDeployment,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime: Option<TriggerRuntimeState>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerSnapshotConfig {
    pub config_hash: String,
    pub config: TriggerConfig,
    pub deployments: Vec<TriggerDeployment>,
    pub runtime: Vec<TriggerRuntimeState>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerSnapshot {
    #[serde(default)]
    pub revision: u64,
    pub enabled_count: usize,
    pub running_count: usize,
    pub error_count: usize,
    pub configs: Vec<TriggerSnapshotConfig>,
    pub recent_runs: Vec<TriggerRun>,
    #[serde(default)]
    pub active_session_trigger_session_ids: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerPolicyInput {
    #[serde(default)]
    pub cooldown_ms: Option<u64>,
    #[serde(default)]
    pub max_concurrent_runs: Option<u8>,
    #[serde(default)]
    pub when_busy: Option<TriggerWhenBusy>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerDeploymentCreateInput {
    #[serde(default)]
    pub deployment_id: Option<String>,
    #[serde(default)]
    pub origin: Option<TriggerDeploymentOrigin>,
    #[serde(default)]
    pub enabled: Option<bool>,
    pub target: TriggerTarget,
    #[serde(default)]
    pub local_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerCreateInput {
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub source: TriggerSource,
    pub action: TriggerAction,
    #[serde(default)]
    pub policy: Option<TriggerPolicyInput>,
    #[serde(default)]
    pub deployment: Option<TriggerDeploymentCreateInput>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerPatchInput {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_nullable_string")]
    pub description: Option<Option<String>>,
}

fn deserialize_optional_nullable_string<'de, D>(
    deserializer: D,
) -> Result<Option<Option<String>>, D::Error>
where
    D: Deserializer<'de>,
{
    Option::<String>::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerRunInput {
    #[serde(default)]
    pub prompt_override: Option<String>,
    #[serde(default)]
    pub event_summary: Option<String>,
    #[serde(default)]
    pub deployment_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerExecutionResult {
    pub run: TriggerRun,
    pub result: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ScriptTriggerSourceType {
    Script,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScriptTriggerSource {
    #[serde(rename = "type")]
    pub source_type: ScriptTriggerSourceType,
    pub path: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_with_instance: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_output_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(untagged)]
pub enum TriggerSourceV2 {
    Trigger(TriggerSource),
    Script(ScriptTriggerSource),
}

impl TriggerSourceV2 {
    pub fn as_v1(&self) -> Option<&TriggerSource> {
        match self {
            Self::Trigger(TriggerSource::Schedule {
                schedule_kind: TriggerScheduleKind::Once,
                ..
            })
            | Self::Script(_) => None,
            Self::Trigger(source) => Some(source),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerTemplate {
    pub template_id: String,
    pub definition_hash: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub source: TriggerSourceV2,
    pub action: TriggerAction,
    #[serde(default)]
    pub policy: TriggerPolicy,
    pub created_at: String,
    pub updated_at: String,
}

impl TriggerTemplate {
    pub fn runtime_config(&self) -> Option<TriggerConfig> {
        let source = self.source.as_v1()?.clone();
        Some(TriggerConfig {
            config_hash: self.definition_hash.clone(),
            name: self.name.clone(),
            description: self.description.clone(),
            source,
            action: self.action.clone(),
            policy: self.policy.clone(),
            created_at: self.created_at.clone(),
            updated_at: self.updated_at.clone(),
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerTemplateRef {
    pub template_id: String,
    pub applied_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerSourceRef {
    pub instance_id: String,
    pub session_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerSourceBinding {
    pub instance_id: String,
    pub session_trigger_id: String,
    pub target_session_id: String,
    pub source_ref: TriggerSourceRef,
    pub state: SessionTriggerState,
    pub revision: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerSourceBindingList {
    #[serde(default)]
    pub revision: u64,
    #[serde(default)]
    pub bindings: Vec<SessionTriggerSourceBinding>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TriggerSourceEventKind {
    Status,
    Message,
    Unavailable,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerSourceEvent {
    pub source_ref: TriggerSourceRef,
    pub event_kind: TriggerSourceEventKind,
    pub event_id: String,
    pub generated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_story_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_status: Option<TriggerAiSessionStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_phase: Option<TriggerAiSessionPhase>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<TriggerAiSessionStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phase: Option<TriggerAiSessionPhase>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SessionTriggerLifecycle {
    Template,
    Temporary,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum SessionTriggerState {
    Active,
    Paused,
    Exhausted,
    Expired,
    Cancelled,
    Error,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TriggerDeliveryState {
    None,
    Queued,
    Written,
    Unknown,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum SessionTriggerEventType {
    Manual,
    Schedule,
    // Compatibility for v0.0.77: the Rust protocol enum previously used
    // lowercase serialization and could persist or emit "filechange" /
    // "aisession". Kebab-case matches the public protocol; keep aliases so
    // existing run records and older wire payloads remain readable.
    #[serde(alias = "filechange")]
    FileChange,
    #[serde(alias = "aisession")]
    AiSession,
    Script,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SessionTriggerRunStatus {
    Reserved,
    Running,
    Completed,
    Failed,
    Skipped,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerDelivery {
    pub request_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    #[serde(default = "default_delivery_state")]
    pub state: TriggerDeliveryState,
}

fn default_delivery_state() -> TriggerDeliveryState {
    TriggerDeliveryState::None
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTrigger {
    pub session_trigger_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_request_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_ref: Option<TriggerTemplateRef>,
    pub definition_hash: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub source: TriggerSourceV2,
    pub action: TriggerAction,
    pub policy: TriggerPolicy,
    pub target: TriggerTarget,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_ref: Option<TriggerSourceRef>,
    pub lifecycle: SessionTriggerLifecycle,
    #[serde(default = "default_session_trigger_state")]
    pub state: SessionTriggerState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_runs: Option<u32>,
    #[serde(default)]
    pub runs_accepted: u32,
    #[serde(default)]
    pub runs_skipped: u32,
    #[serde(default)]
    pub active_run_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schedule_anchor_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_run_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

fn default_session_trigger_state() -> SessionTriggerState {
    SessionTriggerState::Active
}

impl SessionTrigger {
    pub fn is_runnable(&self) -> bool {
        self.state == SessionTriggerState::Active
    }

    pub fn is_forked(&self) -> bool {
        self.template_ref
            .as_ref()
            .is_some_and(|template_ref| template_ref.applied_hash != self.definition_hash)
    }

    pub fn runtime_config(&self) -> Option<TriggerConfig> {
        let source = self.source.as_v1()?.clone();
        Some(TriggerConfig {
            config_hash: self.definition_hash.clone(),
            name: self.name.clone(),
            description: self.description.clone(),
            source,
            action: self.action.clone(),
            policy: self.policy.clone(),
            created_at: self.created_at.clone(),
            updated_at: self.updated_at.clone(),
        })
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ScriptTriggerRuntimeStatus {
    Starting,
    Running,
    Stopped,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScriptTriggerRuntime {
    #[serde(default)]
    pub revision: u64,
    pub status: ScriptTriggerRuntimeStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_output_line: Option<String>,
}

/// Read-only admission state owned by the controlled-instance scheduler. It is
/// present only while a queue-policy event waits for the target Session and its
/// user queue to become idle. The internal pending event stays instance-private.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerPending {
    pub since: String,
    pub updated_at: String,
}

/// Read-only session trigger projection returned by snapshots and deltas.
/// Script runtime state is owned by the controlled instance process table and
/// is never persisted into the SessionTrigger record.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerView {
    #[serde(flatten)]
    pub trigger: SessionTrigger,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub script_runtime: Option<ScriptTriggerRuntime>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending: Option<SessionTriggerPending>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerRun {
    pub run_id: String,
    pub session_trigger_id: String,
    pub instance_id: String,
    pub event_type: SessionTriggerEventType,
    pub status: SessionTriggerRunStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_event_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_cursor: Option<String>,
    pub target: TriggerTarget,
    pub prompt_preview: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivery: Option<TriggerDelivery>,
    #[serde(default)]
    pub quota_consumed: bool,
    pub started_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerTemplateSnapshot {
    #[serde(default)]
    pub revision: u64,
    #[serde(default)]
    pub templates: Vec<TriggerTemplate>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerSnapshot {
    #[serde(default)]
    pub revision: u64,
    pub session_id: String,
    #[serde(default)]
    pub triggers: Vec<SessionTriggerView>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SessionTriggerChangeKind {
    Upsert,
    Remove,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerChange {
    pub revision: u64,
    pub session_id: String,
    pub session_trigger_id: String,
    pub change: SessionTriggerChangeKind,
}

/// Persisted only for retry-safe SessionTrigger creation. It stores no prompt,
/// source body, or action target beyond the owning session identity.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerRequestReceipt {
    pub session_id: String,
    pub client_request_id: String,
    pub session_trigger_id: String,
    pub created_at: String,
}

/// Compact source-event dedupe ledger, independent from bounded run history.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerSourceReceipt {
    pub session_trigger_id: String,
    pub dedupe_key: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerDelta {
    pub revision: u64,
    pub session_id: String,
    pub since_revision: u64,
    #[serde(default)]
    pub sync_required: bool,
    #[serde(default)]
    pub upserts: Vec<SessionTriggerView>,
    #[serde(default)]
    pub removed_session_trigger_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerV2Index {
    #[serde(default = "default_trigger_v2_schema_version")]
    pub schema_version: u8,
    #[serde(default)]
    pub revision: u64,
    #[serde(default)]
    pub templates: Vec<TriggerTemplate>,
    #[serde(default)]
    pub session_triggers: Vec<SessionTrigger>,
    #[serde(default)]
    pub runs: Vec<SessionTriggerRun>,
    #[serde(default)]
    pub session_trigger_changes: Vec<SessionTriggerChange>,
    #[serde(default)]
    pub request_receipts: Vec<SessionTriggerRequestReceipt>,
    #[serde(default)]
    pub source_receipts: Vec<SessionTriggerSourceReceipt>,
}

fn default_trigger_v2_schema_version() -> u8 {
    2
}

impl Default for TriggerV2Index {
    fn default() -> Self {
        Self {
            schema_version: 2,
            revision: 0,
            templates: Vec::new(),
            session_triggers: Vec::new(),
            runs: Vec::new(),
            session_trigger_changes: Vec::new(),
            request_receipts: Vec::new(),
            source_receipts: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerTemplateInput {
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub source: Option<TriggerSourceV2>,
    pub action: TriggerAction,
    #[serde(default)]
    pub policy: Option<TriggerPolicyInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerCreateInput {
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub source: TriggerSourceV2,
    pub action: TriggerAction,
    #[serde(default)]
    pub policy: Option<TriggerPolicyInput>,
    pub target: TriggerTarget,
    #[serde(default)]
    pub source_ref: Option<TriggerSourceRef>,
    #[serde(default)]
    pub max_runs: Option<u32>,
    #[serde(default)]
    pub expires_at: Option<String>,
    #[serde(default)]
    pub client_request_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerApplyTemplateInput {
    pub target: TriggerTarget,
    #[serde(default)]
    pub source_ref: Option<TriggerSourceRef>,
    #[serde(default)]
    pub max_runs: Option<u32>,
    #[serde(default)]
    pub expires_at: Option<String>,
    #[serde(default)]
    pub client_request_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerUpdateInput {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_nullable_string")]
    pub description: Option<Option<String>>,
    #[serde(default)]
    pub source: Option<TriggerSourceV2>,
    #[serde(default)]
    pub action: Option<TriggerAction>,
    #[serde(default)]
    pub policy: Option<TriggerPolicyInput>,
    #[serde(default)]
    pub state: Option<SessionTriggerState>,
    #[serde(default)]
    pub max_runs: Option<u32>,
    #[serde(default)]
    pub expires_at: Option<String>,
    #[serde(default)]
    pub schedule_anchor_at: Option<String>,
    #[serde(default)]
    pub next_run_at: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerRunRequest {
    #[serde(default)]
    pub prompt_override: Option<String>,
    #[serde(default)]
    pub event_summary: Option<String>,
    #[serde(default)]
    pub source_event_id: Option<String>,
    #[serde(default)]
    pub source_cursor: Option<String>,
    // Explicit opt-in for queue-policy manual runs to merge into the private
    // pending event when the target AI Session is busy. Callers send it only
    // after confirming sessionBusyPolicy=true on the instance.
    #[serde(default)]
    pub defer_while_busy: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerRunResult {
    pub trigger: SessionTrigger,
    pub run: SessionTriggerRun,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerRunDeferredSummary {
    pub since: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerRunDeferredResult {
    pub trigger: SessionTrigger,
    pub deferred: SessionTriggerRunDeferredSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(untagged)]
pub enum SessionTriggerRunAdmissionResult {
    Immediate(SessionTriggerRunResult),
    Deferred(SessionTriggerRunDeferredResult),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerMutationResult {
    pub trigger: SessionTrigger,
    #[serde(default)]
    pub created: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerTemplateMutationResult {
    pub template: TriggerTemplate,
    #[serde(default)]
    pub created: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerCandidate {
    pub session_id: String,
    pub session_trigger_id: String,
    pub template_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_name: Option<String>,
    pub applied_hash: String,
    pub definition_hash: String,
    pub forked: bool,
    pub lifecycle: SessionTriggerLifecycle,
    pub state: SessionTriggerState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_runs: Option<u32>,
    pub runs_accepted: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerCandidateList {
    pub revision: u64,
    pub template_id: String,
    #[serde(default)]
    pub candidates: Vec<SessionTriggerCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerPropagationItem {
    pub session_id: String,
    pub session_trigger_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerPropagationInput {
    pub source: TriggerSourceV2,
    pub action: TriggerAction,
    #[serde(default)]
    pub policy: Option<TriggerPolicyInput>,
    pub definition_hash: String,
    #[serde(default)]
    pub template_name: Option<String>,
    pub items: Vec<SessionTriggerPropagationItem>,
    #[serde(default)]
    pub include_forked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerPropagationItemError {
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerPropagationItemResult {
    pub session_id: String,
    pub session_trigger_id: String,
    pub updated: bool,
    #[serde(default)]
    pub forked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<SessionTriggerPropagationItemError>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTriggerPropagationResult {
    pub template_id: String,
    pub definition_hash: String,
    pub revision: u64,
    #[serde(default)]
    pub results: Vec<SessionTriggerPropagationItemResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TriggerTemplateChange {
    Created,
    Updated,
    Deleted,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TriggerSessionChange {
    Created,
    Updated,
    Removed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerTemplateChangedEvent {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instance_id: Option<String>,
    pub template_id: String,
    pub definition_hash: String,
    pub revision: u64,
    pub change: TriggerTemplateChange,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerSessionChangedEvent {
    pub instance_id: String,
    pub session_id: String,
    pub session_trigger_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_ref: Option<TriggerSourceRef>,
    pub revision: u64,
    pub change: TriggerSessionChange,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<SessionTriggerState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lifecycle: Option<SessionTriggerLifecycle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_active: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_runs: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runs_accepted: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerRunChangedEvent {
    pub instance_id: String,
    pub session_id: String,
    pub session_trigger_id: String,
    pub run_id: String,
    pub revision: u64,
    pub status: SessionTriggerRunStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivery_state: Option<TriggerDeliveryState>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TriggerScriptRuntimeChangedEvent {
    pub instance_id: String,
    pub session_id: String,
    pub session_trigger_id: String,
    pub script_runtime: ScriptTriggerRuntime,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn trigger_wire_models_keep_camel_case_defaults_and_discriminators() {
        let source: TriggerSource = serde_json::from_value(json!({
            "type": "schedule",
            "intervalMs": 5000
        }))
        .expect("interval source");
        assert_eq!(
            serde_json::to_value(source).expect("source json"),
            json!({
                "type": "schedule",
                "scheduleKind": "interval",
                "intervalMs": 5000
            })
        );

        let file_source: TriggerSource = serde_json::from_value(json!({
            "type": "file-change",
            "roots": ["/workspace"],
            "globs": ["**/*.rs"]
        }))
        .expect("file source");
        assert_eq!(
            serde_json::to_value(file_source).expect("file source json"),
            json!({
                "type": "file-change",
                "roots": ["/workspace"],
                "globs": ["**/*.rs"],
                "debounceMs": 1500
            })
        );
    }

    #[test]
    fn trigger_index_presence_projection_defaults_empty_and_round_trips() {
        let index: TriggerIndex = serde_json::from_value(json!({})).expect("default index");
        assert!(index.active_session_trigger_session_ids.is_empty());
        let encoded = serde_json::to_value(TriggerIndex {
            active_session_trigger_session_ids: vec!["ses_active".to_string()],
            ..TriggerIndex::default()
        })
        .expect("index json");
        assert_eq!(
            encoded["activeSessionTriggerSessionIds"],
            json!(["ses_active"])
        );
    }

    #[test]
    fn trigger_snapshot_revision_defaults_for_legacy_producers() {
        let legacy: TriggerSnapshot = serde_json::from_value(json!({
            "enabledCount": 0,
            "runningCount": 0,
            "errorCount": 0,
            "configs": [],
            "recentRuns": []
        }))
        .expect("legacy snapshot");
        assert_eq!(legacy.revision, 0);

        let current: TriggerSnapshot = serde_json::from_value(json!({
            "revision": 5,
            "enabledCount": 0,
            "runningCount": 0,
            "errorCount": 0,
            "configs": [],
            "recentRuns": []
        }))
        .expect("current snapshot");
        assert_eq!(current.revision, 5);
    }

    #[test]
    fn trigger_session_event_presence_is_optional_for_legacy_producers() {
        let legacy: TriggerSessionChangedEvent = serde_json::from_value(json!({
            "instanceId": "inst_1",
            "sessionId": "ses_1",
            "sessionTriggerId": "stg_1",
            "revision": 3,
            "change": "updated",
            "state": "active"
        }))
        .expect("legacy session event");
        assert_eq!(legacy.session_active, None);

        let current: TriggerSessionChangedEvent = serde_json::from_value(json!({
            "instanceId": "inst_1",
            "sessionId": "ses_1",
            "sessionTriggerId": "stg_1",
            "revision": 4,
            "change": "removed",
            "sessionActive": true
        }))
        .expect("current session event");
        assert_eq!(current.session_active, Some(true));
    }

    #[test]
    fn trigger_patch_distinguishes_absent_from_null_description() {
        let unchanged: TriggerPatchInput = serde_json::from_value(json!({})).expect("empty patch");
        assert_eq!(unchanged.description, None);
        let cleared: TriggerPatchInput =
            serde_json::from_value(json!({ "description": null })).expect("clear patch");
        assert_eq!(cleared.description, Some(None));
        let updated: TriggerPatchInput =
            serde_json::from_value(json!({ "description": "updated" })).expect("update patch");
        assert_eq!(updated.description, Some(Some("updated".to_string())));
    }

    #[test]
    fn session_trigger_event_type_serializes_kebab_and_reads_legacy_lowercase() {
        for (legacy, parsed, encoded) in [
            (
                "filechange",
                SessionTriggerEventType::FileChange,
                "file-change",
            ),
            (
                "aisession",
                SessionTriggerEventType::AiSession,
                "ai-session",
            ),
            (
                "file-change",
                SessionTriggerEventType::FileChange,
                "file-change",
            ),
            (
                "ai-session",
                SessionTriggerEventType::AiSession,
                "ai-session",
            ),
        ] {
            let value: SessionTriggerEventType =
                serde_json::from_value(json!(legacy)).expect("compatible event type");
            assert_eq!(value, parsed);
            assert_eq!(
                serde_json::to_value(parsed).expect("event type json"),
                json!(encoded)
            );
        }
    }
}

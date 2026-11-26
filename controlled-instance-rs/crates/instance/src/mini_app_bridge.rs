use std::{
    collections::{HashMap, HashSet},
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use chrono::{DateTime, SecondsFormat, Utc};
use controlled_instance_ai_session::{
    AiSession, AiSessionController, AiSessionCreateInput, AiSessionMessageInput,
    AiSessionModelSelection, AiSessionPermissionMode, AiSessionRuntime, AiSessionRuntimePathInput,
};
use controlled_instance_protocol::{
    mint_entity_id, AiSessionTimelineActivityStatus, AiSessionTimelineItem,
    MiniAppBridgeAiSessionCreateInput, MiniAppBridgeAiSessionCreateResult,
    MiniAppBridgeAiSessionItem, MiniAppBridgeAiSessionListInput, MiniAppBridgeAiSessionListResult,
    MiniAppBridgeAiSessionReadInput, MiniAppBridgeAiSessionReadResult,
    MiniAppBridgeAiSessionSummary, MiniAppBridgeAiSessionTurn, MiniAppBridgeAiSessionTurnReadInput,
    MiniAppBridgeAiSessionTurnReadResult, MiniAppBridgeBinding, MiniAppBridgeCapabilities,
    MiniAppBridgeErrorCode, MiniAppBridgeFileEncoding, MiniAppBridgeFileReadInput,
    MiniAppBridgeFileReadResult, MiniAppBridgePagination, MiniAppBridgePermissionMode,
    MiniAppBridgeScriptExecuteInput, MiniAppBridgeScriptRunInput, MiniAppBridgeSession,
    MiniAppScriptRun, MiniAppScriptRunError, MiniAppScriptRunErrorCode, MiniAppScriptRunStatus,
    MINI_APP_BRIDGE_CAPABILITY_AI_SESSION_CREATE, MINI_APP_BRIDGE_CAPABILITY_AI_SESSION_READ,
    MINI_APP_BRIDGE_CAPABILITY_FILE_READ, MINI_APP_BRIDGE_CAPABILITY_SCRIPT_EXECUTE,
    MINI_APP_BRIDGE_FILE_MAX_BYTES, MINI_APP_SCRIPT_DEFAULT_MAX_OUTPUT_BYTES,
    MINI_APP_SCRIPT_DEFAULT_TIMEOUT_MS, MINI_APP_SCRIPT_MAX_CONCURRENT_RUNS,
    MINI_APP_SCRIPT_RUN_RETENTION_MS,
};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use thiserror::Error;
use tokio::sync::watch;

use crate::{
    mini_app_script_executor::{MiniAppScriptProcessRequest, MiniAppScriptRunner},
    mini_apps::{
        canonical_mini_app_json, MiniAppArtifactKind, MiniAppInstanceScript, MiniAppPackageStore,
    },
};

#[derive(Debug, Error)]
#[error("{message}")]
pub struct MiniAppBridgeError {
    pub code: MiniAppBridgeErrorCode,
    pub message: String,
    pub path: Option<String>,
}

impl MiniAppBridgeError {
    pub fn new(code: MiniAppBridgeErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            path: None,
        }
    }

    pub fn at(
        code: MiniAppBridgeErrorCode,
        message: impl Into<String>,
        path: impl Into<String>,
    ) -> Self {
        Self {
            code,
            message: message.into(),
            path: Some(path.into()),
        }
    }

    pub fn status_code(&self) -> u16 {
        match self.code {
            MiniAppBridgeErrorCode::BridgeSessionNotFound
            | MiniAppBridgeErrorCode::BridgeAiSessionNotFound
            | MiniAppBridgeErrorCode::BridgeScriptNotFound
            | MiniAppBridgeErrorCode::BridgeScriptRunNotFound => 404,
            MiniAppBridgeErrorCode::BridgeSessionExpired
            | MiniAppBridgeErrorCode::BridgeCapabilityDenied
            | MiniAppBridgeErrorCode::BridgePathForbidden
            | MiniAppBridgeErrorCode::BridgeAiSessionForbidden => 403,
            MiniAppBridgeErrorCode::BridgeRevisionMismatch
            | MiniAppBridgeErrorCode::BridgeSessionConflict
            | MiniAppBridgeErrorCode::BridgePackageMismatch
            | MiniAppBridgeErrorCode::BridgeWorkspaceUnavailable
            | MiniAppBridgeErrorCode::BridgeScriptBusy
            | MiniAppBridgeErrorCode::BridgeScriptRunConflict
            | MiniAppBridgeErrorCode::BridgeScriptUnavailable => 409,
            MiniAppBridgeErrorCode::BridgeFileTooLarge => 413,
            MiniAppBridgeErrorCode::BridgeFileNotFound => 404,
            _ => 400,
        }
    }
}

#[derive(Clone)]
struct StoredBridgeSession {
    binding: MiniAppBridgeBinding,
    session: MiniAppBridgeSession,
    workspace_root: PathBuf,
    declared_script_ids: HashSet<String>,
    expires_at: DateTime<Utc>,
}

#[derive(Clone)]
struct StoredScriptRun {
    actor_ref: String,
    fingerprint: String,
    record: MiniAppScriptRun,
    cancelled: Arc<AtomicBool>,
    completion: watch::Sender<bool>,
}

#[derive(Default)]
struct ScriptRuns {
    runs: HashMap<String, StoredScriptRun>,
    idempotency: HashMap<String, String>,
}

pub struct MiniAppBridgeController {
    instance_id: String,
    workspace_root: Option<PathBuf>,
    ai_sessions: Arc<AiSessionRuntime>,
    ai_session_controller: Arc<AiSessionController>,
    ttl: Duration,
    sessions: Mutex<HashMap<String, StoredBridgeSession>>,
    script_execution: Arc<dyn MiniAppScriptRunner>,
    script_runs: Mutex<ScriptRuns>,
}

impl MiniAppBridgeController {
    pub fn new(
        instance_id: String,
        workspace_root: PathBuf,
        ai_sessions: Arc<AiSessionRuntime>,
        ai_session_controller: Arc<AiSessionController>,
        script_execution: Arc<dyn MiniAppScriptRunner>,
    ) -> Self {
        let workspace_root = fs::canonicalize(&workspace_root)
            .ok()
            .filter(|path| path.is_dir());
        Self {
            instance_id,
            workspace_root,
            ai_sessions,
            ai_session_controller,
            ttl: Duration::from_millis(
                controlled_instance_protocol::MINI_APP_BRIDGE_SESSION_TTL_MS,
            ),
            sessions: Mutex::new(HashMap::new()),
            script_execution,
            script_runs: Mutex::new(ScriptRuns::default()),
        }
    }

    #[cfg(test)]
    pub(crate) fn with_ttl(mut self, ttl: Duration) -> Self {
        self.ttl = ttl;
        self
    }

    pub fn script_execution_available(&self) -> bool {
        self.script_execution.available()
    }

    pub fn start(
        &self,
        store: &mut MiniAppPackageStore,
        input: MiniAppBridgeBinding,
    ) -> Result<MiniAppBridgeSession, MiniAppBridgeError> {
        if let Some(previous) = self.require_optional(&input.session_id)? {
            if previous.binding == input {
                return Ok(previous.session);
            }
            return Err(MiniAppBridgeError::new(
                MiniAppBridgeErrorCode::BridgeSessionConflict,
                "Bridge session ID is already bound to another view.",
            ));
        }
        let workspace_root = self.workspace_root.clone().ok_or_else(|| {
            MiniAppBridgeError::new(
                MiniAppBridgeErrorCode::BridgeWorkspaceUnavailable,
                "The instance has no authorized primary workspace.",
            )
        })?;
        let frontend = store
            .verify_artifact(MiniAppArtifactKind::Frontend, &input.frontend_digest)
            .map_err(|error| {
                MiniAppBridgeError::new(
                    MiniAppBridgeErrorCode::BridgePackageMismatch,
                    error.message,
                )
            })?;
        let manifest = frontend.manifest.as_frontend().ok_or_else(|| {
            MiniAppBridgeError::new(
                MiniAppBridgeErrorCode::BridgePackageMismatch,
                "The bound frontend digest is not a frontend package.",
            )
        })?;
        if let Some(instance_digest) = input.instance_digest.as_deref() {
            store
                .verify_artifact(MiniAppArtifactKind::Instance, instance_digest)
                .map_err(|error| {
                    MiniAppBridgeError::new(
                        MiniAppBridgeErrorCode::BridgePackageMismatch,
                        error.message,
                    )
                })?;
        }
        let declared = manifest.capabilities.clone().unwrap_or_default();
        let declared_script_ids = manifest
            .scripts
            .as_deref()
            .unwrap_or_default()
            .iter()
            .map(|script| script.id.clone())
            .collect::<HashSet<_>>();
        let capabilities = MiniAppBridgeCapabilities {
            file_read: declared
                .iter()
                .any(|capability| capability == MINI_APP_BRIDGE_CAPABILITY_FILE_READ),
            ai_session_read: declared
                .iter()
                .any(|capability| capability == MINI_APP_BRIDGE_CAPABILITY_AI_SESSION_READ),
            ai_session_create: declared
                .iter()
                .any(|capability| capability == MINI_APP_BRIDGE_CAPABILITY_AI_SESSION_CREATE),
            script_execute: declared
                .iter()
                .any(|capability| capability == MINI_APP_BRIDGE_CAPABILITY_SCRIPT_EXECUTE)
                && self.script_execution.available()
                && input.instance_digest.is_some(),
        };
        let now = Utc::now();
        let expires_at = now + chrono::Duration::from_std(self.ttl).unwrap_or_default();
        let session = MiniAppBridgeSession {
            id: input.session_id.clone(),
            instance_id: self.instance_id.clone(),
            app_id: input.app_id.clone(),
            view_id: input.view_id.clone(),
            revision: input.revision,
            frontend_digest: input.frontend_digest.clone(),
            instance_digest: input.instance_digest.clone(),
            story_id: input.story_id.clone(),
            capabilities,
            workspace_id: "primary".to_string(),
            expires_at: expires_at.to_rfc3339_opts(SecondsFormat::Millis, true),
        };
        self.sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(
                input.session_id.clone(),
                StoredBridgeSession {
                    binding: input,
                    session: session.clone(),
                    workspace_root,
                    declared_script_ids,
                    expires_at,
                },
            );
        Ok(session)
    }

    pub fn close(&self, binding: &MiniAppBridgeBinding) -> Result<bool, MiniAppBridgeError> {
        let mut sessions = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        sessions.retain(|_, session| session.expires_at > Utc::now());
        let Some(session) = sessions.get(&binding.session_id) else {
            return Ok(false);
        };
        assert_same_binding(session, binding)?;
        Ok(sessions.remove(&binding.session_id).is_some())
    }

    pub fn read_file(
        &self,
        binding: &MiniAppBridgeBinding,
        input: &MiniAppBridgeFileReadInput,
    ) -> Result<MiniAppBridgeFileReadResult, MiniAppBridgeError> {
        let session = self.require_session(binding, |capabilities| capabilities.file_read)?;
        if !safe_relative_path(&input.path) {
            return Err(MiniAppBridgeError::at(
                MiniAppBridgeErrorCode::BridgePathForbidden,
                "Workspace path must stay inside the authorized root.",
                input.path.clone(),
            ));
        }
        let candidate = input
            .path
            .split('/')
            .fold(session.workspace_root.clone(), |path, segment| {
                path.join(segment)
            });
        let canonical = fs::canonicalize(&candidate).map_err(|_| {
            MiniAppBridgeError::at(
                MiniAppBridgeErrorCode::BridgeFileNotFound,
                "Workspace file was not found.",
                input.path.clone(),
            )
        })?;
        if !canonical.starts_with(&session.workspace_root) {
            return Err(MiniAppBridgeError::at(
                MiniAppBridgeErrorCode::BridgePathForbidden,
                "Workspace file escapes the authorized root.",
                input.path.clone(),
            ));
        }
        let source_metadata = fs::symlink_metadata(&candidate).map_err(|_| {
            MiniAppBridgeError::at(
                MiniAppBridgeErrorCode::BridgeFileNotFound,
                "Workspace file was not found.",
                input.path.clone(),
            )
        })?;
        if source_metadata.file_type().is_symlink() {
            return Err(MiniAppBridgeError::at(
                MiniAppBridgeErrorCode::BridgePathForbidden,
                "Workspace file must not be a symbolic link.",
                input.path.clone(),
            ));
        }
        let metadata = fs::metadata(&canonical).map_err(|_| {
            MiniAppBridgeError::at(
                MiniAppBridgeErrorCode::BridgeFileNotFound,
                "Workspace file was not found.",
                input.path.clone(),
            )
        })?;
        if !metadata.is_file() {
            return Err(MiniAppBridgeError::at(
                MiniAppBridgeErrorCode::BridgeFileNotRegular,
                "Workspace path is not a regular file.",
                input.path.clone(),
            ));
        }
        if metadata.len() > MINI_APP_BRIDGE_FILE_MAX_BYTES {
            return Err(MiniAppBridgeError::at(
                MiniAppBridgeErrorCode::BridgeFileTooLarge,
                format!("Workspace file exceeds {MINI_APP_BRIDGE_FILE_MAX_BYTES} bytes."),
                input.path.clone(),
            ));
        }
        let bytes = fs::read(&canonical).map_err(|_| {
            MiniAppBridgeError::at(
                MiniAppBridgeErrorCode::BridgeFileNotFound,
                "Workspace file was not found.",
                input.path.clone(),
            )
        })?;
        if bytes.len() as u64 != metadata.len() {
            return Err(MiniAppBridgeError::at(
                MiniAppBridgeErrorCode::BridgeFileNotRegular,
                "Workspace file changed while it was read.",
                input.path.clone(),
            ));
        }
        let content = match input.encoding {
            MiniAppBridgeFileEncoding::Utf8 => String::from_utf8(bytes.clone()).map_err(|_| {
                MiniAppBridgeError::at(
                    MiniAppBridgeErrorCode::BridgeFileNotUtf8,
                    "Workspace file is not valid UTF-8.",
                    input.path.clone(),
                )
            })?,
            MiniAppBridgeFileEncoding::Base64 => {
                use base64::Engine as _;
                base64::engine::general_purpose::STANDARD.encode(&bytes)
            }
        };
        Ok(MiniAppBridgeFileReadResult {
            path: input.path.clone(),
            encoding: input.encoding,
            content,
            size_bytes: bytes.len() as u64,
            digest: digest_bytes(&bytes),
        })
    }

    pub fn list_ai_sessions(
        &self,
        binding: &MiniAppBridgeBinding,
        input: &MiniAppBridgeAiSessionListInput,
    ) -> Result<MiniAppBridgeAiSessionListResult, MiniAppBridgeError> {
        let session = self.require_session(binding, |capabilities| capabilities.ai_session_read)?;
        let mut candidates = self.authorized_ai_sessions(&session);
        candidates.sort_by(|left, right| {
            right
                .updated_at
                .cmp(&left.updated_at)
                .then_with(|| left.id.cmp(&right.id))
        });
        let total = candidates.len() as u64;
        let offset = input.page.saturating_sub(1).saturating_mul(input.page_size) as usize;
        let sessions = candidates
            .into_iter()
            .skip(offset)
            .take(input.page_size as usize)
            .map(|session| session_summary(&session))
            .collect();
        Ok(MiniAppBridgeAiSessionListResult {
            sessions,
            pagination: pagination(total, input.page, input.page_size),
        })
    }

    pub fn read_ai_session(
        &self,
        binding: &MiniAppBridgeBinding,
        input: &MiniAppBridgeAiSessionReadInput,
    ) -> Result<MiniAppBridgeAiSessionReadResult, MiniAppBridgeError> {
        let session = self.require_session(binding, |capabilities| capabilities.ai_session_read)?;
        let target = self.require_ai_session(&session, &input.session_id)?;
        let cwd = target
            .cwd
            .as_deref()
            .and_then(|cwd| fs::canonicalize(cwd).ok())
            .and_then(|cwd| {
                cwd.strip_prefix(&session.workspace_root)
                    .ok()
                    .map(|relative| {
                        let value = relative
                            .components()
                            .filter_map(|component| component.as_os_str().to_str())
                            .collect::<Vec<_>>()
                            .join("/");
                        if value.is_empty() {
                            ".".to_string()
                        } else {
                            value
                        }
                    })
            });
        let model_name = target
            .model_selection
            .as_ref()
            .and_then(|selection| selection.get("modelName"))
            .and_then(Value::as_str)
            .map(ToString::to_string);
        Ok(MiniAppBridgeAiSessionReadResult {
            session: session_summary(&target),
            cwd,
            model_name,
            reasoning_effort: target.reasoning_effort.clone(),
            turns: target
                .conversation_turns()
                .into_iter()
                .filter_map(turn_summary)
                .take(50)
                .collect(),
        })
    }

    pub async fn read_ai_session_turn(
        &self,
        binding: &MiniAppBridgeBinding,
        input: &MiniAppBridgeAiSessionTurnReadInput,
    ) -> Result<MiniAppBridgeAiSessionTurnReadResult, MiniAppBridgeError> {
        let session = self.require_session(binding, |capabilities| capabilities.ai_session_read)?;
        let target = self.require_ai_session(&session, &input.session_id)?;
        let turn = target
            .conversation_turns()
            .into_iter()
            .find(|turn| {
                turn.get("id").and_then(Value::as_str) == Some(input.turn_id.as_str())
                    || turn.get("providerTurnId").and_then(Value::as_str)
                        == Some(input.turn_id.as_str())
            })
            .cloned()
            .ok_or_else(|| {
                MiniAppBridgeError::at(
                    MiniAppBridgeErrorCode::BridgeAiSessionNotFound,
                    "AI Session turn was not found.",
                    input.turn_id.clone(),
                )
            })?;
        let actual_turn_id = turn
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or(input.turn_id.as_str())
            .to_string();
        let timeline = self
            .ai_session_controller
            .turn_timeline(&target.id, &actual_turn_id)
            .await
            .map_err(|error| {
                MiniAppBridgeError::new(
                    MiniAppBridgeErrorCode::BridgeCapabilityDenied,
                    error.to_string(),
                )
            })?;
        let total = timeline.items.len() as u64;
        let offset = input.page.saturating_sub(1).saturating_mul(input.page_size) as usize;
        let items = timeline
            .items
            .into_iter()
            .skip(offset)
            .take(input.page_size as usize)
            .map(|item| {
                project_timeline_item(&target.id, &actual_turn_id, item, input.max_text_chars)
            })
            .collect();
        Ok(MiniAppBridgeAiSessionTurnReadResult {
            session_id: target.id,
            turn_id: actual_turn_id,
            items,
            pagination: pagination(total, input.page, input.page_size),
        })
    }

    pub async fn create_ai_session(
        self: &Arc<Self>,
        binding: &MiniAppBridgeBinding,
        input: MiniAppBridgeAiSessionCreateInput,
    ) -> Result<MiniAppBridgeAiSessionCreateResult, MiniAppBridgeError> {
        let session =
            self.require_session(binding, |capabilities| capabilities.ai_session_create)?;
        let permission_mode = match input.permission_mode {
            MiniAppBridgePermissionMode::Ask => AiSessionPermissionMode::Ask,
        };
        let model_selection = input
            .model_selection
            .map(|selection| AiSessionModelSelection {
                model_entity_id: selection.model_entity_id,
                model_name: selection.model_name,
                model_upstream_name: selection.model_upstream_name,
            });
        let result = self
            .ai_session_controller
            .create_session(AiSessionCreateInput {
                agent: input.agent,
                cwd: AiSessionRuntimePathInput {
                    runtime_path_type: "runtime-path".to_string(),
                    path: session.workspace_root.display().to_string(),
                },
                cwd_folder_id: None,
                git_selection: None,
                workspace_selection: None,
                model_selection,
                reasoning_effort: input
                    .reasoning_effort
                    .map(|effort| effort.as_str().to_string()),
                story_id: session.session.story_id.clone(),
                message: AiSessionMessageInput {
                    message: input.message,
                    mode: None,
                    client_request_id: Some(input.client_request_id),
                    attachments: Vec::new(),
                    references: Vec::new(),
                    permission_mode: Some(permission_mode),
                },
            })
            .await
            .map_err(|error| {
                MiniAppBridgeError::new(
                    MiniAppBridgeErrorCode::BridgeAiSessionCreateFailed,
                    error.to_string(),
                )
            })?;
        Ok(MiniAppBridgeAiSessionCreateResult {
            disposition: if result.disposition == "already-created" {
                "already-created".to_string()
            } else {
                "created".to_string()
            },
            ai_session_id: result.ai_session_id,
        })
    }

    pub fn execute_script(
        self: &Arc<Self>,
        store: &mut MiniAppPackageStore,
        binding: &MiniAppBridgeBinding,
        input: MiniAppBridgeScriptExecuteInput,
    ) -> Result<MiniAppScriptRun, MiniAppBridgeError> {
        let session = self.require_session(binding, |capabilities| capabilities.script_execute)?;
        let instance_digest = session.session.instance_digest.clone().ok_or_else(|| {
            MiniAppBridgeError::new(
                MiniAppBridgeErrorCode::BridgeScriptUnavailable,
                "Script execution requires an instance package.",
            )
        })?;
        if !session.declared_script_ids.contains(&input.script_id) {
            return Err(MiniAppBridgeError::at(
                MiniAppBridgeErrorCode::BridgeScriptNotFound,
                format!("The frontend does not declare script {}.", input.script_id),
                input.script_id,
            ));
        }
        let resolved = store
            .read_instance_script(&instance_digest, &input.script_id)
            .map_err(|_| {
                MiniAppBridgeError::at(
                    MiniAppBridgeErrorCode::BridgeScriptNotFound,
                    format!(
                        "Instance package does not expose script {}.",
                        input.script_id
                    ),
                    input.script_id.clone(),
                )
            })?;
        let validated_input = validate_script_input(&resolved.script, input.input)?;
        let key = canonical_mini_app_json(&serde_json::json!({
            "actorRef": session.binding.actor_ref,
            "appId": session.binding.app_id,
            "revision": session.binding.revision,
            "instanceDigest": instance_digest,
            "clientRequestId": input.client_request_id,
        }));
        let fingerprint = canonical_mini_app_json(&serde_json::json!({
            "scriptId": input.script_id,
            "input": validated_input,
        }));
        self.prune_script_runs();

        let run_id = mint_entity_id("mini_app_run");
        let cancelled = Arc::new(AtomicBool::new(false));
        let (completion, _) = watch::channel(false);
        let record = MiniAppScriptRun {
            run_id: run_id.clone(),
            client_request_id: input.client_request_id.clone(),
            app_id: session.binding.app_id.clone(),
            revision: session.binding.revision,
            frontend_digest: session.binding.frontend_digest.clone(),
            instance_digest: instance_digest.clone(),
            script_id: input.script_id.clone(),
            status: MiniAppScriptRunStatus::Running,
            started_at: Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
            completed_at: None,
            output: None,
            error: None,
            stdout: String::new(),
            stderr: String::new(),
            output_bytes: 0,
            output_truncated: false,
        };
        {
            let mut runs = self
                .script_runs
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(existing_id) = runs.idempotency.get(&key).cloned() {
                if let Some(existing) = runs.runs.get(&existing_id) {
                    if existing.fingerprint != fingerprint {
                        return Err(MiniAppBridgeError::new(
                            MiniAppBridgeErrorCode::BridgeScriptRunConflict,
                            "The request identity was already used for a different script invocation.",
                        ));
                    }
                    return Ok(existing.record.clone());
                }
                runs.idempotency.remove(&key);
            }
            let active = runs
                .runs
                .values()
                .filter(|run| run.record.status == MiniAppScriptRunStatus::Running)
                .collect::<Vec<_>>();
            if active.len() >= MINI_APP_SCRIPT_MAX_CONCURRENT_RUNS {
                return Err(MiniAppBridgeError::new(
                    MiniAppBridgeErrorCode::BridgeScriptBusy,
                    "The instance reached its concurrent script execution limit.",
                ));
            }
            if active.iter().any(|run| {
                run.record.app_id == session.binding.app_id
                    && run.record.revision == session.binding.revision
                    && run.record.instance_digest == instance_digest
            }) {
                return Err(MiniAppBridgeError::new(
                    MiniAppBridgeErrorCode::BridgeScriptBusy,
                    "This App already has a script running.",
                ));
            }
            runs.runs.insert(
                run_id.clone(),
                StoredScriptRun {
                    actor_ref: session.binding.actor_ref.clone(),
                    fingerprint,
                    record: record.clone(),
                    cancelled: cancelled.clone(),
                    completion: completion.clone(),
                },
            );
            runs.idempotency.insert(key, run_id.clone());
        }

        let runner = self.script_execution.clone();
        let this = self.clone();
        let response = record.clone();
        let entry_path = resolved.entry_path;
        let package_root = resolved.artifact.root;
        let script = resolved.script;
        tokio::spawn(async move {
            let result = runner
                .run(MiniAppScriptProcessRequest {
                    entry_path: &entry_path,
                    package_root: &package_root,
                    input: &validated_input,
                    timeout_ms: script
                        .timeout_ms
                        .unwrap_or(MINI_APP_SCRIPT_DEFAULT_TIMEOUT_MS),
                    max_output_bytes: script
                        .max_output_bytes
                        .unwrap_or(MINI_APP_SCRIPT_DEFAULT_MAX_OUTPUT_BYTES),
                    cancelled,
                })
                .await;
            let mut record = record;
            let mut status = result.status;
            let mut output = result.output;
            let mut error = result.error;
            if status == MiniAppScriptRunStatus::Succeeded {
                if let Some(schema) = script.output_schema.as_ref() {
                    let null = Value::Null;
                    if let Err(message) =
                        validate_json_schema(schema, output.as_ref().unwrap_or(&null))
                    {
                        status = MiniAppScriptRunStatus::Failed;
                        output = None;
                        error = Some(MiniAppScriptRunError {
                            code: MiniAppScriptRunErrorCode::ScriptOutputInvalid,
                            message,
                        });
                    }
                }
            }
            record.status = status;
            record.completed_at = Some(Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true));
            record.output = output;
            record.error = error;
            record.stdout = result.stdout;
            record.stderr = result.stderr;
            record.output_bytes = result.output_bytes;
            record.output_truncated = result.output_truncated;
            let completion = {
                let mut runs = this
                    .script_runs
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                if let Some(run) = runs.runs.get_mut(&run_id) {
                    run.record = record;
                    run.completion.clone()
                } else {
                    completion
                }
            };
            let _ = completion.send(true);
        });

        Ok(response)
    }

    pub fn read_script_run(
        &self,
        binding: &MiniAppBridgeBinding,
        input: &MiniAppBridgeScriptRunInput,
    ) -> Result<MiniAppScriptRun, MiniAppBridgeError> {
        let session = self.require_session(binding, |capabilities| capabilities.script_execute)?;
        self.prune_script_runs();
        let runs = self
            .script_runs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let run = runs.runs.get(&input.run_id).ok_or_else(|| {
            MiniAppBridgeError::new(
                MiniAppBridgeErrorCode::BridgeScriptRunNotFound,
                "Script run was not found.",
            )
        })?;
        assert_script_run_scope(run, &session)?;
        Ok(run.record.clone())
    }

    pub async fn cancel_script_run(
        &self,
        binding: &MiniAppBridgeBinding,
        input: &MiniAppBridgeScriptRunInput,
    ) -> Result<MiniAppScriptRun, MiniAppBridgeError> {
        let session = self.require_session(binding, |capabilities| capabilities.script_execute)?;
        self.prune_script_runs();
        let (completion, was_running) = {
            let runs = self
                .script_runs
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let run = runs.runs.get(&input.run_id).ok_or_else(|| {
                MiniAppBridgeError::new(
                    MiniAppBridgeErrorCode::BridgeScriptRunNotFound,
                    "Script run was not found.",
                )
            })?;
            assert_script_run_scope(run, &session)?;
            let was_running = run.record.status == MiniAppScriptRunStatus::Running;
            if was_running {
                run.cancelled.store(true, Ordering::SeqCst);
            }
            (run.completion.clone(), was_running)
        };
        if was_running {
            let mut receiver = completion.subscribe();
            let finished = *completion.borrow();
            if !finished {
                let _ = receiver.changed().await;
            }
        }
        let runs = self
            .script_runs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        runs.runs
            .get(&input.run_id)
            .map(|run| run.record.clone())
            .ok_or_else(|| {
                MiniAppBridgeError::new(
                    MiniAppBridgeErrorCode::BridgeScriptRunNotFound,
                    "Script run was not found.",
                )
            })
    }

    fn prune_script_runs(&self) {
        let cutoff =
            Utc::now() - chrono::Duration::milliseconds(MINI_APP_SCRIPT_RUN_RETENTION_MS as i64);
        let mut runs = self
            .script_runs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        runs.runs.retain(|_, run| {
            let Some(completed_at) = run
                .record
                .completed_at
                .as_deref()
                .and_then(|value| DateTime::parse_from_rfc3339(value).ok())
            else {
                return true;
            };
            completed_at.with_timezone(&Utc) >= cutoff
        });
        let live = runs.runs.keys().cloned().collect::<HashSet<_>>();
        runs.idempotency.retain(|_, run_id| live.contains(run_id));
    }

    fn require_optional(
        &self,
        session_id: &str,
    ) -> Result<Option<StoredBridgeSession>, MiniAppBridgeError> {
        let mut sessions = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        sessions.retain(|_, session| session.expires_at > Utc::now());
        Ok(sessions.get(session_id).cloned())
    }

    fn require_session(
        &self,
        binding: &MiniAppBridgeBinding,
        capability: impl FnOnce(&MiniAppBridgeCapabilities) -> bool,
    ) -> Result<StoredBridgeSession, MiniAppBridgeError> {
        let mut sessions = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        sessions.retain(|_, session| session.expires_at > Utc::now());
        let session = sessions.get(&binding.session_id).cloned().ok_or_else(|| {
            MiniAppBridgeError::new(
                MiniAppBridgeErrorCode::BridgeSessionNotFound,
                "Bridge session was not found.",
            )
        })?;
        assert_same_binding(&session, binding)?;
        if !capability(&session.session.capabilities) {
            return Err(MiniAppBridgeError::new(
                MiniAppBridgeErrorCode::BridgeCapabilityDenied,
                "Bridge capability is not granted.",
            ));
        }
        Ok(session)
    }

    fn authorized_ai_sessions(&self, session: &StoredBridgeSession) -> Vec<AiSession> {
        self.ai_sessions
            .list()
            .into_iter()
            .filter(|candidate| {
                candidate
                    .lineage
                    .as_ref()
                    .and_then(|lineage| lineage.get("kind"))
                    .and_then(Value::as_str)
                    != Some("subagent")
            })
            .filter(|candidate| {
                session.session.story_id.is_none() || candidate.story_id == session.session.story_id
            })
            .collect()
    }

    fn require_ai_session(
        &self,
        session: &StoredBridgeSession,
        session_id: &str,
    ) -> Result<AiSession, MiniAppBridgeError> {
        let target = self.ai_sessions.get(session_id).ok_or_else(|| {
            MiniAppBridgeError::new(
                MiniAppBridgeErrorCode::BridgeAiSessionNotFound,
                "AI Session was not found.",
            )
        })?;
        if session
            .session
            .story_id
            .as_deref()
            .is_some_and(|story_id| target.story_id.as_deref() != Some(story_id))
            || target
                .lineage
                .as_ref()
                .and_then(|lineage| lineage.get("kind"))
                .and_then(Value::as_str)
                == Some("subagent")
        {
            return Err(MiniAppBridgeError::new(
                MiniAppBridgeErrorCode::BridgeAiSessionForbidden,
                "AI Session is not exposed through this App.",
            ));
        }
        Ok(target)
    }
}

fn assert_same_binding(
    session: &StoredBridgeSession,
    binding: &MiniAppBridgeBinding,
) -> Result<(), MiniAppBridgeError> {
    if session.binding.actor_ref != binding.actor_ref {
        return Err(MiniAppBridgeError::new(
            MiniAppBridgeErrorCode::BridgeCapabilityDenied,
            "Bridge session belongs to another operator.",
        ));
    }
    if session.binding.app_id != binding.app_id
        || session.binding.view_id != binding.view_id
        || session.binding.revision != binding.revision
        || session.binding.frontend_digest != binding.frontend_digest
        || session.binding.instance_digest != binding.instance_digest
        || session.binding.story_id != binding.story_id
    {
        return Err(MiniAppBridgeError::new(
            MiniAppBridgeErrorCode::BridgeRevisionMismatch,
            "Bridge request does not match the bound App revision.",
        ));
    }
    Ok(())
}

fn assert_script_run_scope(
    run: &StoredScriptRun,
    session: &StoredBridgeSession,
) -> Result<(), MiniAppBridgeError> {
    if run.actor_ref != session.binding.actor_ref
        || run.record.app_id != session.binding.app_id
        || run.record.revision != session.binding.revision
        || run.record.frontend_digest != session.binding.frontend_digest
        || Some(run.record.instance_digest.as_str()) != session.binding.instance_digest.as_deref()
    {
        return Err(MiniAppBridgeError::new(
            MiniAppBridgeErrorCode::BridgeScriptRunNotFound,
            "Script run was not found.",
        ));
    }
    Ok(())
}

fn validate_script_input(
    script: &MiniAppInstanceScript,
    input: Value,
) -> Result<Value, MiniAppBridgeError> {
    if let Some(schema) = script.input_schema.as_ref() {
        validate_json_schema(schema, &input).map_err(|message| {
            MiniAppBridgeError::at(
                MiniAppBridgeErrorCode::BridgeScriptInputInvalid,
                message,
                "$",
            )
        })?;
    }
    Ok(input)
}

fn validate_json_schema(schema: &Map<String, Value>, value: &Value) -> Result<(), String> {
    let schema = Value::Object(schema.clone());
    let validator = jsonschema::validator_for(&schema).map_err(|error| error.to_string())?;
    validator.validate(value).map_err(|error| error.to_string())
}

fn safe_relative_path(value: &str) -> bool {
    let bytes = value.as_bytes();
    !value.is_empty()
        && value.len() <= 4_096
        && !value.contains('\0')
        && !value.contains('\\')
        && !value.starts_with('/')
        && !(bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':')
        && value
            .split('/')
            .all(|segment| !segment.is_empty() && segment != "." && segment != "..")
}

fn digest_bytes(bytes: &[u8]) -> String {
    format!("sha256:{}", hex::encode(Sha256::digest(bytes)))
}

fn pagination(total_items: u64, page: u64, page_size: u64) -> MiniAppBridgePagination {
    MiniAppBridgePagination {
        page,
        page_size,
        total_items,
        total_pages: if total_items == 0 {
            0
        } else {
            total_items.div_ceil(page_size)
        },
        has_more: page.saturating_mul(page_size) < total_items,
    }
}

fn session_summary(session: &AiSession) -> MiniAppBridgeAiSessionSummary {
    MiniAppBridgeAiSessionSummary {
        id: session.id.clone(),
        agent: session.agent.clone(),
        title: session
            .title
            .clone()
            .filter(|title| !title.trim().is_empty()),
        status: session.status.clone(),
        story_id: session.story_id.clone(),
        updated_at: session.updated_at.clone(),
    }
}

fn turn_summary(turn: &Value) -> Option<MiniAppBridgeAiSessionTurn> {
    let started_at = turn
        .get("startedAt")
        .and_then(Value::as_str)
        .or_else(|| turn.get("updatedAt").and_then(Value::as_str))
        .or_else(|| turn.get("completedAt").and_then(Value::as_str))?
        .to_string();
    Some(MiniAppBridgeAiSessionTurn {
        id: turn.get("id")?.as_str()?.to_string(),
        status: turn
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("running")
            .to_string(),
        phase: turn
            .get("phase")
            .and_then(Value::as_str)
            .unwrap_or("unknown")
            .to_string(),
        started_at: started_at.clone(),
        updated_at: turn
            .get("updatedAt")
            .and_then(Value::as_str)
            .unwrap_or(started_at.as_str())
            .to_string(),
        completed_at: turn
            .get("completedAt")
            .and_then(Value::as_str)
            .map(ToString::to_string),
    })
}

fn truncate_text(value: &str, max_chars: u64) -> String {
    value.chars().take(max_chars as usize).collect()
}

fn project_timeline_item(
    session_id: &str,
    turn_id: &str,
    item: AiSessionTimelineItem,
    max_text_chars: u64,
) -> MiniAppBridgeAiSessionItem {
    let id = format!("{session_id}:{turn_id}:{}", item.id());
    match item {
        AiSessionTimelineItem::UserMessage { text, .. } => MiniAppBridgeAiSessionItem {
            id,
            item_type: "user-message".to_string(),
            text: Some(truncate_text(&text, max_text_chars)),
            activity_kind: None,
            title: None,
            status: None,
            summary: None,
            input: None,
            output: None,
        },
        AiSessionTimelineItem::AiMessage { text, .. } => MiniAppBridgeAiSessionItem {
            id,
            item_type: "ai-message".to_string(),
            text: Some(truncate_text(&text, max_text_chars)),
            activity_kind: None,
            title: None,
            status: None,
            summary: None,
            input: None,
            output: None,
        },
        AiSessionTimelineItem::Activity {
            activity_kind,
            title,
            status,
            summary,
            input,
            output,
            ..
        } => MiniAppBridgeAiSessionItem {
            id,
            item_type: "activity".to_string(),
            text: None,
            activity_kind: Some(activity_kind),
            title: Some(title),
            status: status.map(|status| {
                match status {
                    AiSessionTimelineActivityStatus::Running => "running",
                    AiSessionTimelineActivityStatus::Completed => "completed",
                    AiSessionTimelineActivityStatus::Failed => "failed",
                    AiSessionTimelineActivityStatus::Waiting => "waiting",
                }
                .to_string()
            }),
            summary: summary.map(|value| truncate_text(&value, max_text_chars)),
            input: input.map(|value| truncate_text(&value, max_text_chars)),
            output: output.map(|value| truncate_text(&value, max_text_chars)),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mini_app_script_executor::MiniAppScriptProcessResult;
    use async_trait::async_trait;
    use controlled_instance_ai_session::{
        AiSessionConversationAttachmentStore, ProviderCreateInput, ProviderCreateResult,
        ProviderError, ProviderMessage,
    };
    use controlled_instance_protocol::{
        AiSessionProviderCapability, AiSessionProviderTimelineCapabilities,
        AiSessionReasoningEffortCapabilities, AiSessionTimelineItem, AiSessionTurnTimeline,
        MiniAppBridgeAiSessionSummary, MiniAppBridgeModelSelection, MiniAppBridgeReasoningEffort,
    };
    use serde_json::json;
    use std::{future::Future, pin::Pin, sync::Mutex as StdMutex, time::Instant};
    use tempfile::TempDir;

    const TIMESTAMP: &str = "2026-11-26T00:00:00.000Z";
    const ACTOR: &str = "actor_0000000001";
    const APP_ID: &str = "mini_app_0000000000001";

    #[test]
    fn bridge_ai_session_create_rejects_privileged_permission_modes() {
        for permission_mode in ["auto-review", "full-access"] {
            let input = json!({
                "clientRequestId": "create_privileged",
                "message": "Create a privileged session",
                "permissionMode": permission_mode
            });
            assert!(
                serde_json::from_value::<MiniAppBridgeAiSessionCreateInput>(input).is_err(),
                "Bridge accepted {permission_mode}"
            );
        }
    }

    #[derive(Clone)]
    struct BridgeTestProvider {
        creates: Arc<StdMutex<Vec<ProviderCreateInput>>>,
    }

    #[async_trait]
    impl controlled_instance_ai_session::AiSessionControlProvider for BridgeTestProvider {
        fn agent(&self) -> &str {
            "codex"
        }

        fn capability(&self) -> AiSessionProviderCapability {
            AiSessionProviderCapability {
                agent: "codex".to_string(),
                actions: Default::default(),
                permission_modes: Vec::new(),
                timeline: AiSessionProviderTimelineCapabilities {
                    session_read: false,
                    turn_read: true,
                    live_items: false,
                },
                model_selection: None,
                reasoning_effort: Some(AiSessionReasoningEffortCapabilities {
                    select_at_create: true,
                    update_during_session: false,
                }),
                hierarchy: None,
            }
        }

        async fn create_session(
            &self,
            input: ProviderCreateInput,
        ) -> Result<ProviderCreateResult, ProviderError> {
            self.creates
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .push(input.clone());
            Ok(ProviderCreateResult {
                provider_session_id: "provider_created".to_string(),
                cwd: input.cwd,
                model_selection: input.model_selection,
                reasoning_effort: input.reasoning_effort,
            })
        }

        async fn start_message(
            &self,
            _session: &AiSession,
            _input: ProviderMessage,
        ) -> Result<controlled_instance_ai_session::ProviderAction, ProviderError> {
            Ok(controlled_instance_ai_session::ProviderAction::simple(
                "send",
            ))
        }

        async fn turn_timeline(
            &self,
            session: &AiSession,
            turn_id: &str,
        ) -> Result<AiSessionTurnTimeline, ProviderError> {
            Ok(AiSessionTurnTimeline {
                session_id: session.id.clone(),
                turn_id: turn_id.to_string(),
                items: vec![
                    AiSessionTimelineItem::UserMessage {
                        id: "user_item".to_string(),
                        turn_id: turn_id.to_string(),
                        text: "hello timeline".to_string(),
                        attachments: None,
                    },
                    AiSessionTimelineItem::AiMessage {
                        id: "ai_item".to_string(),
                        turn_id: turn_id.to_string(),
                        text: "a".repeat(40),
                    },
                ],
                generated_at: TIMESTAMP.to_string(),
            })
        }
    }

    #[derive(Clone)]
    struct BridgeTestScriptRunner {
        available: bool,
        delay: Option<Duration>,
        result: MiniAppScriptProcessResult,
        calls: Arc<StdMutex<Vec<Value>>>,
    }

    impl BridgeTestScriptRunner {
        fn succeed(delay: Option<Duration>) -> Self {
            Self {
                available: true,
                delay,
                result: MiniAppScriptProcessResult {
                    status: MiniAppScriptRunStatus::Succeeded,
                    output: Some(json!({ "ok": true })),
                    error: None,
                    stdout: "done\n".to_string(),
                    stderr: String::new(),
                    output_bytes: 5,
                    output_truncated: false,
                },
                calls: Arc::new(StdMutex::new(Vec::new())),
            }
        }

        fn unavailable() -> Self {
            Self {
                available: false,
                delay: None,
                result: MiniAppScriptProcessResult::default(),
                calls: Arc::new(StdMutex::new(Vec::new())),
            }
        }

        fn calls(&self) -> Vec<Value> {
            self.calls
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .clone()
        }
    }

    impl MiniAppScriptRunner for BridgeTestScriptRunner {
        fn available(&self) -> bool {
            self.available
        }

        fn run<'a>(
            &'a self,
            request: MiniAppScriptProcessRequest<'a>,
        ) -> Pin<Box<dyn Future<Output = MiniAppScriptProcessResult> + Send + 'a>> {
            self.calls
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .push(request.input.clone());
            let result = self.result.clone();
            let delay = self.delay;
            let cancelled = request.cancelled.clone();
            Box::pin(async move {
                let Some(delay) = delay else {
                    return result;
                };
                let deadline = Instant::now() + delay;
                while Instant::now() < deadline {
                    if cancelled.load(Ordering::SeqCst) {
                        return MiniAppScriptProcessResult {
                            status: MiniAppScriptRunStatus::Cancelled,
                            error: Some(MiniAppScriptRunError {
                                code: MiniAppScriptRunErrorCode::ScriptCancelled,
                                message: "The script run was cancelled.".to_string(),
                            }),
                            ..MiniAppScriptProcessResult::default()
                        };
                    }
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
                if cancelled.load(Ordering::SeqCst) {
                    return MiniAppScriptProcessResult {
                        status: MiniAppScriptRunStatus::Cancelled,
                        error: Some(MiniAppScriptRunError {
                            code: MiniAppScriptRunErrorCode::ScriptCancelled,
                            message: "The script run was cancelled.".to_string(),
                        }),
                        ..MiniAppScriptProcessResult::default()
                    };
                }
                result
            })
        }
    }

    struct BridgeFixture {
        root: TempDir,
        workspace: PathBuf,
        store: MiniAppPackageStore,
        prepared: crate::mini_apps::MiniAppPreparedRevision,
        runtime: Arc<AiSessionRuntime>,
        bridge: Arc<MiniAppBridgeController>,
        creates: Arc<StdMutex<Vec<ProviderCreateInput>>>,
    }

    fn fixture_session(
        id: &str,
        story_id: Option<&str>,
        cwd: Option<&std::path::Path>,
        lineage: Option<Value>,
    ) -> AiSession {
        serde_json::from_value(json!({
            "id": id,
            "agent": "codex",
            "creationSource": "ai-session",
            "storyId": story_id,
            "lineage": lineage,
            "title": id,
            "cwd": cwd.map(|cwd| cwd.display().to_string()),
            "status": "completed",
            "phase": "completed",
            "startedAt": TIMESTAMP,
            "updatedAt": TIMESTAMP,
            "turns": [{
                "id": "turn_one",
                "providerTurnId": "provider_turn_one",
                "userPrompt": "hello timeline",
                "status": "completed",
                "phase": "unknown",
                "startedAt": TIMESTAMP,
                "updatedAt": TIMESTAMP,
                "completedAt": TIMESTAMP
            }]
        }))
        .expect("fixture AI Session")
    }

    fn fixture(ttl: Option<Duration>) -> BridgeFixture {
        fixture_with_runner(ttl, Arc::new(BridgeTestScriptRunner::unavailable()))
    }

    fn fixture_with_runner(
        ttl: Option<Duration>,
        script_execution: Arc<dyn MiniAppScriptRunner>,
    ) -> BridgeFixture {
        let root = tempfile::tempdir().expect("tempdir");
        let workspace = root.path().join("workspace");
        fs::create_dir_all(workspace.join("subdir")).expect("workspace");
        fs::write(workspace.join("hello.txt"), "hello from workspace").expect("hello file");
        fs::write(workspace.join("subdir/nested.txt"), "nested").expect("nested file");
        fs::write(workspace.join("invalid.bin"), [0xff, 0xfe]).expect("invalid file");
        fs::write(
            workspace.join("large.txt"),
            vec![b'a'; MINI_APP_BRIDGE_FILE_MAX_BYTES as usize + 1],
        )
        .expect("large file");
        let outside = root.path().join("outside.txt");
        fs::write(&outside, "outside").expect("outside file");
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, workspace.join("escape.txt"))
                .expect("outside symlink");
            std::os::unix::fs::symlink(
                workspace.join("hello.txt"),
                workspace.join("inside-link.txt"),
            )
            .expect("inside symlink");
        }

        let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../test/fixtures/mini-app-packages");
        let mut store = MiniAppPackageStore::new(root.path().join("store"));
        let prepared = store
            .prepare_revision(3, source.join("frontend"), Some(&source.join("instance")))
            .expect("prepared mini app");

        let runtime = Arc::new(AiSessionRuntime::new("instance_one", None));
        runtime
            .save(fixture_session(
                "ai_story_one",
                Some("story_one"),
                Some(&workspace.join("subdir")),
                None,
            ))
            .expect("story session");
        runtime
            .save(fixture_session(
                "ai_other_story",
                Some("story_two"),
                None,
                None,
            ))
            .expect("other story session");
        runtime
            .save(fixture_session(
                "ai_subagent",
                Some("story_one"),
                None,
                Some(json!({
                    "kind": "subagent",
                    "parentProviderSessionId": "provider_parent"
                })),
            ))
            .expect("subagent session");

        let attachment_root = root.path().join("data");
        let attachments = Arc::new(AiSessionConversationAttachmentStore::new(&attachment_root));
        let streams = Arc::new(attachments.draft_streams());
        let controller = AiSessionController::new(runtime.clone(), attachments, streams, None);
        let creates = Arc::new(StdMutex::new(Vec::new()));
        controller.register_provider(Arc::new(BridgeTestProvider {
            creates: creates.clone(),
        }));
        let mut bridge = MiniAppBridgeController::new(
            "instance_one".to_string(),
            workspace.clone(),
            runtime.clone(),
            controller,
            script_execution,
        );
        if let Some(ttl) = ttl {
            bridge = bridge.with_ttl(ttl);
        }
        BridgeFixture {
            root,
            workspace,
            store,
            prepared,
            runtime,
            bridge: Arc::new(bridge),
            creates,
        }
    }

    fn binding(fixture: &BridgeFixture) -> MiniAppBridgeBinding {
        MiniAppBridgeBinding {
            session_id: "bridge_one".to_string(),
            actor_ref: ACTOR.to_string(),
            app_id: APP_ID.to_string(),
            view_id: "view_one".to_string(),
            revision: 3,
            frontend_digest: fixture.prepared.frontend.reference.digest.clone(),
            instance_digest: fixture
                .prepared
                .instance
                .as_ref()
                .map(|artifact| artifact.reference.digest.clone()),
            story_id: Some("story_one".to_string()),
        }
    }

    fn bridge_code(expected: MiniAppBridgeErrorCode) -> impl FnOnce(MiniAppBridgeError) {
        move |error| assert_eq!(error.code, expected)
    }

    #[test]
    fn bridge_authorization_errors_match_the_shared_contract_fixture() {
        let contract: Value = serde_json::from_str(include_str!(
            "../../../../test/fixtures/mini-app-contracts/private-boundary.json"
        ))
        .expect("shared mini-app contract");
        let cases = contract["bridge"]["authorizationCases"]
            .as_array()
            .expect("authorization cases");
        let expected = |id: &str| {
            cases
                .iter()
                .find(|case| case["id"].as_str() == Some(id))
                .unwrap_or_else(|| panic!("missing Bridge contract case {id}"))
        };
        let assert_error = |id: &str, error: MiniAppBridgeError| {
            let expected = expected(id);
            assert_eq!(
                error.code.as_str(),
                expected["expectedCode"].as_str().expect("expected code")
            );
            assert_eq!(
                error.status_code(),
                expected["status"].as_u64().expect("expected status") as u16
            );
        };

        let mut base_fixture = fixture(None);
        let base_binding = binding(&base_fixture);
        base_fixture
            .bridge
            .start(&mut base_fixture.store, base_binding.clone())
            .expect("bridge start");

        for id in ["file-path-escape", "file-symlink", "file-too-large"] {
            let path = expected(id)["value"]
                .as_str()
                .expect("file path")
                .to_string();
            let error = base_fixture
                .bridge
                .read_file(
                    &base_binding,
                    &MiniAppBridgeFileReadInput {
                        path,
                        encoding: MiniAppBridgeFileEncoding::Utf8,
                    },
                )
                .expect_err("contract file rejection");
            assert_error(id, error);
        }

        for (id, changed) in [
            (
                "actor-changed",
                MiniAppBridgeBinding {
                    actor_ref: expected("actor-changed")["value"]
                        .as_str()
                        .expect("actor")
                        .to_string(),
                    ..base_binding.clone()
                },
            ),
            (
                "view-changed",
                MiniAppBridgeBinding {
                    view_id: expected("view-changed")["value"]
                        .as_str()
                        .expect("view")
                        .to_string(),
                    ..base_binding.clone()
                },
            ),
            (
                "revision-changed",
                MiniAppBridgeBinding {
                    revision: expected("revision-changed")["value"]
                        .as_u64()
                        .expect("revision"),
                    ..base_binding.clone()
                },
            ),
            (
                "frontend-digest-changed",
                MiniAppBridgeBinding {
                    frontend_digest: expected("frontend-digest-changed")["value"]
                        .as_str()
                        .expect("frontend digest")
                        .to_string(),
                    ..base_binding.clone()
                },
            ),
            (
                "app-changed",
                MiniAppBridgeBinding {
                    app_id: expected("app-changed")["value"]
                        .as_str()
                        .expect("app id")
                        .to_string(),
                    ..base_binding.clone()
                },
            ),
        ] {
            let error = base_fixture
                .bridge
                .read_file(
                    &changed,
                    &MiniAppBridgeFileReadInput {
                        path: "hello.txt".to_string(),
                        encoding: MiniAppBridgeFileEncoding::Utf8,
                    },
                )
                .expect_err("contract binding rejection");
            assert_error(id, error);
        }

        for id in ["other-story-session", "subagent-session"] {
            let error = base_fixture
                .bridge
                .read_ai_session(
                    &base_binding,
                    &MiniAppBridgeAiSessionReadInput {
                        session_id: expected(id)["value"]
                            .as_str()
                            .expect("AI Session id")
                            .to_string(),
                    },
                )
                .expect_err("contract AI Session rejection");
            assert_error(id, error);
        }

        let conflict = base_fixture
            .bridge
            .start(
                &mut base_fixture.store,
                MiniAppBridgeBinding {
                    view_id: expected("session-rebind")["value"]
                        .as_str()
                        .expect("rebind view")
                        .to_string(),
                    ..base_binding.clone()
                },
            )
            .expect_err("contract session rebind rejection");
        assert_error("session-rebind", conflict);

        let mut expiring = fixture(Some(Duration::from_millis(1)));
        let expiring_binding = binding(&expiring);
        expiring
            .bridge
            .start(&mut expiring.store, expiring_binding.clone())
            .expect("expiring bridge start");
        std::thread::sleep(Duration::from_millis(10));
        let expired = expiring
            .bridge
            .read_file(
                &expiring_binding,
                &MiniAppBridgeFileReadInput {
                    path: "hello.txt".to_string(),
                    encoding: MiniAppBridgeFileEncoding::Utf8,
                },
            )
            .expect_err("contract session expiry rejection");
        assert_error("session-expired", expired);
    }

    #[tokio::test]
    async fn bridge_enforces_package_actor_view_story_and_workspace_boundaries() {
        let mut fixture = fixture(None);
        let binding = binding(&fixture);
        let session = fixture
            .bridge
            .start(&mut fixture.store, binding.clone())
            .expect("bridge start");
        assert_eq!(session.instance_id, "instance_one");
        assert_eq!(session.workspace_id, "primary");
        assert_eq!(
            session.capabilities,
            MiniAppBridgeCapabilities {
                file_read: true,
                ai_session_read: true,
                ai_session_create: true,
                script_execute: false,
            }
        );
        let serialized = serde_json::to_string(&session).expect("serialize session");
        assert!(!serialized.contains(fixture.workspace.to_str().expect("workspace path")));
        assert!(!serialized.contains(ACTOR));

        let file = fixture
            .bridge
            .read_file(
                &binding,
                &MiniAppBridgeFileReadInput {
                    path: "hello.txt".to_string(),
                    encoding: MiniAppBridgeFileEncoding::Utf8,
                },
            )
            .expect("read file");
        assert_eq!(file.content, "hello from workspace");
        assert!(file.digest.starts_with("sha256:"));
        assert_eq!(
            fixture
                .bridge
                .read_file(
                    &binding,
                    &MiniAppBridgeFileReadInput {
                        path: "invalid.bin".to_string(),
                        encoding: MiniAppBridgeFileEncoding::Base64,
                    },
                )
                .expect("base64 read")
                .content,
            "//4="
        );

        for (path, code) in [
            (
                "../outside.txt",
                MiniAppBridgeErrorCode::BridgePathForbidden,
            ),
            ("escape.txt", MiniAppBridgeErrorCode::BridgePathForbidden),
            (
                "inside-link.txt",
                MiniAppBridgeErrorCode::BridgePathForbidden,
            ),
            ("large.txt", MiniAppBridgeErrorCode::BridgeFileTooLarge),
            ("invalid.bin", MiniAppBridgeErrorCode::BridgeFileNotUtf8),
        ] {
            let error = fixture
                .bridge
                .read_file(
                    &binding,
                    &MiniAppBridgeFileReadInput {
                        path: path.to_string(),
                        encoding: MiniAppBridgeFileEncoding::Utf8,
                    },
                )
                .expect_err("forbidden file read");
            bridge_code(code)(error);
        }

        for changed in [
            MiniAppBridgeBinding {
                actor_ref: "actor_0000000002".to_string(),
                ..binding.clone()
            },
            MiniAppBridgeBinding {
                view_id: "view_two".to_string(),
                ..binding.clone()
            },
            MiniAppBridgeBinding {
                revision: 4,
                ..binding.clone()
            },
            MiniAppBridgeBinding {
                frontend_digest: format!("sha256:{}", "0".repeat(64)),
                ..binding.clone()
            },
            MiniAppBridgeBinding {
                app_id: "mini_app_0000000000002".to_string(),
                ..binding.clone()
            },
        ] {
            let error = fixture
                .bridge
                .read_file(
                    &changed,
                    &MiniAppBridgeFileReadInput {
                        path: "hello.txt".to_string(),
                        encoding: MiniAppBridgeFileEncoding::Utf8,
                    },
                )
                .expect_err("mismatched binding");
            let expected = if changed.actor_ref != binding.actor_ref {
                MiniAppBridgeErrorCode::BridgeCapabilityDenied
            } else {
                MiniAppBridgeErrorCode::BridgeRevisionMismatch
            };
            bridge_code(expected)(error);
        }

        let list = fixture
            .bridge
            .list_ai_sessions(
                &binding,
                &MiniAppBridgeAiSessionListInput {
                    page: 1,
                    page_size: 20,
                },
            )
            .expect("list sessions");
        assert_eq!(
            list.sessions
                .iter()
                .map(|session: &MiniAppBridgeAiSessionSummary| session.id.as_str())
                .collect::<Vec<_>>(),
            vec!["ai_story_one"]
        );
        let read = fixture
            .bridge
            .read_ai_session(
                &binding,
                &MiniAppBridgeAiSessionReadInput {
                    session_id: "ai_story_one".to_string(),
                },
            )
            .expect("read session");
        assert_eq!(read.cwd.as_deref(), Some("subdir"));
        assert!(!serde_json::to_string(&read)
            .expect("serialize read")
            .contains(fixture.workspace.to_str().expect("workspace path")));
        for session_id in ["ai_other_story", "ai_subagent"] {
            bridge_code(MiniAppBridgeErrorCode::BridgeAiSessionForbidden)(
                fixture
                    .bridge
                    .read_ai_session(
                        &binding,
                        &MiniAppBridgeAiSessionReadInput {
                            session_id: session_id.to_string(),
                        },
                    )
                    .expect_err("forbidden AI Session"),
            );
        }

        let turn = fixture
            .bridge
            .read_ai_session_turn(
                &binding,
                &MiniAppBridgeAiSessionTurnReadInput {
                    session_id: "ai_story_one".to_string(),
                    turn_id: "provider_turn_one".to_string(),
                    page: 1,
                    page_size: 20,
                    max_text_chars: 8,
                },
            )
            .await
            .expect("turn timeline");
        assert_eq!(turn.turn_id, "turn_one");
        assert_eq!(turn.items[0].text.as_deref(), Some("hello ti"));

        let create_input = MiniAppBridgeAiSessionCreateInput {
            client_request_id: "create_one".to_string(),
            message: "Create a session".to_string(),
            agent: "codex".to_string(),
            permission_mode: MiniAppBridgePermissionMode::Ask,
            model_selection: Some(MiniAppBridgeModelSelection {
                model_entity_id: "model_one".to_string(),
                model_name: "Model One".to_string(),
                model_upstream_name: Some("model-upstream".to_string()),
            }),
            reasoning_effort: Some(MiniAppBridgeReasoningEffort::High),
        };
        let created = fixture
            .bridge
            .create_ai_session(&binding, create_input.clone())
            .await
            .expect("create AI Session");
        assert_eq!(created.disposition, "created");
        let stored = fixture
            .runtime
            .get(&created.ai_session_id)
            .expect("stored session");
        assert_eq!(stored.story_id.as_deref(), Some("story_one"));
        assert_eq!(
            stored.cwd.as_deref(),
            Some(
                fixture
                    .workspace
                    .canonicalize()
                    .expect("canonical")
                    .to_str()
                    .expect("utf8")
            )
        );
        assert_eq!(
            fixture
                .creates
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())[0]
                .permission_mode,
            Some(AiSessionPermissionMode::Ask)
        );
        assert_eq!(
            fixture
                .creates
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())[0]
                .reasoning_effort
                .as_deref(),
            Some("high")
        );
        let repeated = fixture
            .bridge
            .create_ai_session(&binding, create_input)
            .await
            .expect("repeat create");
        assert_eq!(repeated.disposition, "already-created");
        assert_eq!(repeated.ai_session_id, created.ai_session_id);

        assert!(fixture.bridge.close(&binding).expect("close bridge"));
        bridge_code(MiniAppBridgeErrorCode::BridgeSessionNotFound)(
            fixture
                .bridge
                .read_file(
                    &binding,
                    &MiniAppBridgeFileReadInput {
                        path: "hello.txt".to_string(),
                        encoding: MiniAppBridgeFileEncoding::Utf8,
                    },
                )
                .expect_err("closed session"),
        );
        drop(fixture.root);
    }

    #[test]
    fn bridge_allows_non_story_views_to_read_all_non_subagent_sessions() {
        let mut fixture = fixture(None);
        let mut binding = binding(&fixture);
        binding.story_id = None;
        fixture
            .bridge
            .start(&mut fixture.store, binding.clone())
            .expect("bridge start");
        let list = fixture
            .bridge
            .list_ai_sessions(
                &binding,
                &MiniAppBridgeAiSessionListInput {
                    page: 1,
                    page_size: 20,
                },
            )
            .expect("list sessions");
        let ids = list
            .sessions
            .iter()
            .map(|session| session.id.as_str())
            .collect::<Vec<_>>();
        assert!(ids.contains(&"ai_story_one"));
        assert!(ids.contains(&"ai_other_story"));
        assert!(!ids.contains(&"ai_subagent"));
    }

    #[test]
    fn bridge_expires_sessions_and_rejects_rebound_ids() {
        let mut fixture = fixture(Some(Duration::from_secs(1)));
        let binding = binding(&fixture);
        fixture
            .bridge
            .start(&mut fixture.store, binding.clone())
            .expect("bridge start");
        bridge_code(MiniAppBridgeErrorCode::BridgeSessionConflict)(
            fixture
                .bridge
                .start(
                    &mut fixture.store,
                    MiniAppBridgeBinding {
                        view_id: "view_two".to_string(),
                        ..binding.clone()
                    },
                )
                .expect_err("rebound session"),
        );
        std::thread::sleep(Duration::from_millis(1_100));
        bridge_code(MiniAppBridgeErrorCode::BridgeSessionNotFound)(
            fixture
                .bridge
                .read_file(
                    &binding,
                    &MiniAppBridgeFileReadInput {
                        path: "hello.txt".to_string(),
                        encoding: MiniAppBridgeFileEncoding::Utf8,
                    },
                )
                .expect_err("expired session"),
        );
    }

    #[tokio::test]
    async fn bridge_script_runs_return_immediately_and_keep_request_idempotency() {
        let runner = Arc::new(BridgeTestScriptRunner::succeed(Some(
            Duration::from_millis(60),
        )));
        let mut fixture = fixture_with_runner(None, runner.clone());
        let binding = binding(&fixture);
        let session = fixture
            .bridge
            .start(&mut fixture.store, binding.clone())
            .expect("bridge start");
        assert!(session.capabilities.script_execute);
        let input = MiniAppBridgeScriptExecuteInput {
            client_request_id: "run_once".to_string(),
            script_id: "run-checks".to_string(),
            input: json!({ "profile": "strict" }),
        };
        let first = fixture
            .bridge
            .execute_script(&mut fixture.store, &binding, input.clone())
            .expect("execute script");
        assert_eq!(first.status, MiniAppScriptRunStatus::Running);
        tokio::task::yield_now().await;
        assert_eq!(runner.calls(), vec![json!({ "profile": "strict" })]);
        let retry = fixture
            .bridge
            .execute_script(&mut fixture.store, &binding, input.clone())
            .expect("idempotent retry");
        assert_eq!(retry.run_id, first.run_id);
        assert_eq!(runner.calls().len(), 1);
        let conflict = fixture
            .bridge
            .execute_script(
                &mut fixture.store,
                &binding,
                MiniAppBridgeScriptExecuteInput {
                    input: json!({ "profile": "other" }),
                    ..input.clone()
                },
            )
            .expect_err("request identity conflict");
        assert_eq!(
            conflict.code,
            MiniAppBridgeErrorCode::BridgeScriptRunConflict
        );
        let busy = fixture
            .bridge
            .execute_script(
                &mut fixture.store,
                &binding,
                MiniAppBridgeScriptExecuteInput {
                    client_request_id: "run_second".to_string(),
                    input: json!({ "profile": "other" }),
                    ..input
                },
            )
            .expect_err("single App concurrency");
        assert_eq!(busy.code, MiniAppBridgeErrorCode::BridgeScriptBusy);

        tokio::time::sleep(Duration::from_millis(80)).await;
        let completed = fixture
            .bridge
            .read_script_run(
                &binding,
                &MiniAppBridgeScriptRunInput {
                    run_id: first.run_id.clone(),
                },
            )
            .expect("read script run");
        assert_eq!(completed.status, MiniAppScriptRunStatus::Succeeded);
        assert_eq!(completed.output, Some(json!({ "ok": true })));
        assert_eq!(completed.stdout, "done\n");
    }

    #[tokio::test]
    async fn bridge_script_runs_survive_session_recreation_and_can_be_cancelled() {
        let runner = Arc::new(BridgeTestScriptRunner::succeed(Some(Duration::from_secs(
            2,
        ))));
        let mut fixture = fixture_with_runner(None, runner.clone());
        let binding = binding(&fixture);
        fixture
            .bridge
            .start(&mut fixture.store, binding.clone())
            .expect("bridge start");
        let run = fixture
            .bridge
            .execute_script(
                &mut fixture.store,
                &binding,
                MiniAppBridgeScriptExecuteInput {
                    client_request_id: "run_reconnect".to_string(),
                    script_id: "run-checks".to_string(),
                    input: json!({ "profile": "strict" }),
                },
            )
            .expect("execute script");
        assert!(fixture.bridge.close(&binding).expect("close bridge"));
        let resumed = MiniAppBridgeBinding {
            session_id: "bridge_two".to_string(),
            view_id: "view_two".to_string(),
            ..binding
        };
        fixture
            .bridge
            .start(&mut fixture.store, resumed.clone())
            .expect("resume bridge");
        let running = fixture
            .bridge
            .read_script_run(
                &resumed,
                &MiniAppBridgeScriptRunInput {
                    run_id: run.run_id.clone(),
                },
            )
            .expect("read resumed run");
        assert_eq!(running.status, MiniAppScriptRunStatus::Running);
        let cancelled = fixture
            .bridge
            .cancel_script_run(
                &resumed,
                &MiniAppBridgeScriptRunInput { run_id: run.run_id },
            )
            .await
            .expect("cancel script run");
        assert_eq!(cancelled.status, MiniAppScriptRunStatus::Cancelled);
        assert_eq!(
            cancelled.error.as_ref().map(|error| error.code),
            Some(MiniAppScriptRunErrorCode::ScriptCancelled)
        );
    }

    #[tokio::test]
    async fn bridge_script_schema_and_capability_gates_match_node() {
        let runner = Arc::new(BridgeTestScriptRunner::succeed(None));
        let mut fixture = fixture_with_runner(None, runner);
        let script_binding = binding(&fixture);
        fixture
            .bridge
            .start(&mut fixture.store, script_binding.clone())
            .expect("bridge start");
        let invalid = fixture
            .bridge
            .execute_script(
                &mut fixture.store,
                &script_binding,
                MiniAppBridgeScriptExecuteInput {
                    client_request_id: "bad_input".to_string(),
                    script_id: "run-checks".to_string(),
                    input: json!({}),
                },
            )
            .expect_err("invalid input");
        assert_eq!(
            invalid.code,
            MiniAppBridgeErrorCode::BridgeScriptInputInvalid
        );
        let undeclared = fixture
            .bridge
            .execute_script(
                &mut fixture.store,
                &script_binding,
                MiniAppBridgeScriptExecuteInput {
                    client_request_id: "undeclared".to_string(),
                    script_id: "not-declared".to_string(),
                    input: json!({ "profile": "strict" }),
                },
            )
            .expect_err("undeclared script");
        assert_eq!(
            undeclared.code,
            MiniAppBridgeErrorCode::BridgeScriptNotFound
        );

        let mut invalid_output_runner = BridgeTestScriptRunner::succeed(None);
        invalid_output_runner.result.output = Some(json!({ "ok": "yes" }));
        let mut invalid_output_fixture = fixture_with_runner(None, Arc::new(invalid_output_runner));
        let invalid_output_binding = binding(&invalid_output_fixture);
        invalid_output_fixture
            .bridge
            .start(
                &mut invalid_output_fixture.store,
                invalid_output_binding.clone(),
            )
            .expect("bridge start");
        let invalid_output_run = invalid_output_fixture
            .bridge
            .execute_script(
                &mut invalid_output_fixture.store,
                &invalid_output_binding,
                MiniAppBridgeScriptExecuteInput {
                    client_request_id: "bad_output".to_string(),
                    script_id: "run-checks".to_string(),
                    input: json!({ "profile": "strict" }),
                },
            )
            .expect("execute script");
        tokio::time::sleep(Duration::from_millis(20)).await;
        let invalid_output = invalid_output_fixture
            .bridge
            .read_script_run(
                &invalid_output_binding,
                &MiniAppBridgeScriptRunInput {
                    run_id: invalid_output_run.run_id,
                },
            )
            .expect("read invalid output run");
        assert_eq!(invalid_output.status, MiniAppScriptRunStatus::Failed);
        assert_eq!(
            invalid_output.error.as_ref().map(|error| error.code),
            Some(MiniAppScriptRunErrorCode::ScriptOutputInvalid)
        );

        let mut unavailable =
            fixture_with_runner(None, Arc::new(BridgeTestScriptRunner::unavailable()));
        let unavailable_binding = binding(&unavailable);
        let session = unavailable
            .bridge
            .start(&mut unavailable.store, unavailable_binding.clone())
            .expect("bridge start");
        assert!(!session.capabilities.script_execute);
    }
}

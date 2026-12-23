use crate::references::{append_reference_paths, resolve_references};
use crate::skill_mentions::{
    append_skill_invocations, claude_skill_catalog, skill_invocation_names,
};
use crate::{AiSession, AiSessionControlProvider, ProviderAction, ProviderError, ProviderMessage};
use async_trait::async_trait;
use controlled_instance_core::local_ipc::{connect as connect_local_ipc, LocalIpcEndpoint};
use controlled_instance_protocol::{
    AiSessionAttachmentKind, AiSessionHierarchyCapabilities, AiSessionMentionCapabilities,
    AiSessionModelSelectionCapabilities, AiSessionProviderActions, AiSessionProviderCapability,
    AiSessionProviderTimelineCapabilities, AiSessionReasoningEffortCapabilities,
};
use serde::{de::DeserializeOwned, Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};
use std::{
    env,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::broadcast,
    task::AbortHandle,
    time::timeout,
};

const CLAUDE_CONTROL_PROTOCOL: u8 = 1;
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(5);
const CONTROL_RESPONSE_LIMIT_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum ClaudeControlError {
    #[error("Claude control socket request timed out.")]
    Timeout,
    #[error("Claude control socket connection failed: {0}")]
    Connection(String),
    #[error("Claude control socket returned malformed JSON: {0}")]
    MalformedResponse(String),
    #[error("Claude control socket returned an oversized response.")]
    ResponseTooLarge,
    #[error("Claude worker short id must be 8 lowercase hex characters: {0}")]
    InvalidShort(String),
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeDaemonJob {
    #[serde(default, deserialize_with = "optional_job_field")]
    pub short: Option<String>,
    #[serde(default, deserialize_with = "optional_job_field")]
    pub nonce: Option<String>,
    #[serde(default, deserialize_with = "optional_job_field")]
    pub session_id: Option<String>,
    #[serde(default, deserialize_with = "optional_job_field")]
    pub pid: Option<u32>,
    #[serde(default, deserialize_with = "optional_job_field")]
    pub attempt: Option<u32>,
    #[serde(default, deserialize_with = "optional_job_field")]
    pub started_at: Option<u64>,
    #[serde(default, deserialize_with = "optional_job_field")]
    pub cwd: Option<String>,
    #[serde(default, deserialize_with = "optional_job_field")]
    pub backend: Option<String>,
    #[serde(default, deserialize_with = "optional_job_field")]
    pub tempo: Option<String>,
    #[serde(default, deserialize_with = "optional_job_field")]
    pub state: Option<String>,
    #[serde(default, deserialize_with = "optional_job_field")]
    pub detail: Option<String>,
    #[serde(default, deserialize_with = "optional_job_field")]
    pub intent: Option<String>,
    #[serde(default)]
    pub needs: Option<Value>,
    #[serde(default, deserialize_with = "optional_job_field")]
    pub cli_version: Option<String>,
    #[serde(default, deserialize_with = "optional_job_field")]
    pub source: Option<String>,
}

// Compatibility for v0.0.47: Node reads optional daemon metadata field by field
// and coerces numeric metadata with Number(). Retain the worker if a diagnostic
// field has an older shape, and accept numeric strings before typed decoding.
fn optional_job_field<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    let value = Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value.clone()).ok().or_else(|| {
        value
            .as_str()
            .and_then(|value| serde_json::from_str(value.trim()).ok())
    }))
}

#[derive(Debug, Clone, Default)]
pub struct ClaudeControlClient {
    request_timeout: Duration,
}

impl ClaudeControlClient {
    pub fn new() -> Self {
        let request_timeout = env::var("TASK_HANDOFF_CLAUDE_CONTROL_TIMEOUT_MS")
            .ok()
            .and_then(|value| value.parse::<u64>().ok())
            .filter(|value| *value > 0)
            .map(Duration::from_millis)
            .unwrap_or(DEFAULT_TIMEOUT);
        Self { request_timeout }
    }

    pub fn with_timeout(request_timeout: Duration) -> Self {
        Self { request_timeout }
    }

    pub fn control_socket_path(&self) -> PathBuf {
        claude_control_socket_path_from_env()
    }

    pub async fn call(&self, request: Value) -> Result<Value, ClaudeControlError> {
        self.call_at(request, &self.control_socket_path()).await
    }

    pub async fn call_at(
        &self,
        request: Value,
        socket_path: &Path,
    ) -> Result<Value, ClaudeControlError> {
        let mut request = match request {
            Value::Object(object) => object,
            _ => {
                return Err(ClaudeControlError::MalformedResponse(
                    "request must be a JSON object".to_string(),
                ))
            }
        };
        request.insert("proto".to_string(), json!(CLAUDE_CONTROL_PROTOCOL));
        let payload = serde_json::to_vec(&Value::Object(request)).map_err(|error| {
            ClaudeControlError::MalformedResponse(format!("failed to encode request: {error}"))
        })?;

        timeout(self.request_timeout, async move {
            let endpoint = LocalIpcEndpoint::explicit(socket_path)
                .map_err(|error| ClaudeControlError::Connection(error.to_string()))?;
            let mut stream = connect_local_ipc(&endpoint)
                .await
                .map_err(|error| ClaudeControlError::Connection(error.to_string()))?;
            stream
                .write_all(&payload)
                .await
                .map_err(|error| ClaudeControlError::Connection(error.to_string()))?;
            stream
                .write_all(b"\n")
                .await
                .map_err(|error| ClaudeControlError::Connection(error.to_string()))?;
            stream
                .flush()
                .await
                .map_err(|error| ClaudeControlError::Connection(error.to_string()))?;
            let mut reader = BufReader::new(stream);
            let mut line = Vec::new();
            reader
                .read_until(b'\n', &mut line)
                .await
                .map_err(|error| ClaudeControlError::Connection(error.to_string()))?;
            if line.len() > CONTROL_RESPONSE_LIMIT_BYTES {
                return Err(ClaudeControlError::ResponseTooLarge);
            }
            let line = line.strip_suffix(b"\n").unwrap_or(&line);
            serde_json::from_slice(line).map_err(|error| {
                ClaudeControlError::MalformedResponse(format!(
                    "{error}: {}",
                    String::from_utf8_lossy(line)
                ))
            })
        })
        .await
        .map_err(|_| ClaudeControlError::Timeout)?
    }

    pub async fn list_jobs(&self) -> Result<Vec<ClaudeDaemonJob>, ClaudeControlError> {
        self.list_jobs_at(&self.control_socket_path()).await
    }

    pub async fn list_jobs_at(
        &self,
        socket_path: &Path,
    ) -> Result<Vec<ClaudeDaemonJob>, ClaudeControlError> {
        let response = self.call_at(json!({ "op": "list" }), socket_path).await?;
        if response.get("ok").and_then(Value::as_bool) != Some(true) {
            return Err(control_response_error(&response));
        }
        Ok(response
            .get("jobs")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|job| serde_json::from_value(job.clone()).ok())
            .collect())
    }

    pub async fn has_job(
        &self,
        short: &str,
        socket_path: &Path,
    ) -> Result<bool, ClaudeControlError> {
        validate_short(short)?;
        let response = self
            .call_at(json!({ "op": "has", "short": short }), socket_path)
            .await?;
        if response.get("ok").and_then(Value::as_bool) != Some(true) {
            return Err(control_response_error(&response));
        }
        Ok(response.get("present").and_then(Value::as_bool) == Some(true))
    }

    pub async fn reply(
        &self,
        short: &str,
        text: &str,
        socket_path: &Path,
    ) -> Result<Value, ClaudeControlError> {
        validate_short(short)?;
        self.call_at(
            json!({ "op": "reply", "short": short, "text": text }),
            socket_path,
        )
        .await
    }

    pub async fn kill(
        &self,
        short: &str,
        signal: &str,
        socket_path: &Path,
    ) -> Result<Value, ClaudeControlError> {
        validate_short(short)?;
        self.call_at(
            json!({ "op": "kill", "short": short, "signal": signal }),
            socket_path,
        )
        .await
    }

    pub async fn subscribe(
        &self,
        short: &str,
        socket_path: &Path,
        tail: Option<u64>,
    ) -> Result<ClaudeSubscription, ClaudeControlError> {
        validate_short(short)?;
        let endpoint = LocalIpcEndpoint::explicit(socket_path)
            .map_err(|error| ClaudeControlError::Connection(error.to_string()))?;
        let mut stream = connect_local_ipc(&endpoint)
            .await
            .map_err(|error| ClaudeControlError::Connection(error.to_string()))?;
        let mut request = json!({
            "proto": CLAUDE_CONTROL_PROTOCOL,
            "op": "subscribe",
            "short": short,
        });
        if let Some(tail) = tail {
            request["tail"] = json!(tail);
        }
        stream
            .write_all(request.to_string().as_bytes())
            .await
            .map_err(|error| ClaudeControlError::Connection(error.to_string()))?;
        stream
            .write_all(b"\n")
            .await
            .map_err(|error| ClaudeControlError::Connection(error.to_string()))?;
        stream
            .flush()
            .await
            .map_err(|error| ClaudeControlError::Connection(error.to_string()))?;

        let (sender, messages) = broadcast::channel(128);
        let task = tokio::spawn(async move {
            let mut reader = BufReader::new(stream);
            let mut line = Vec::new();
            loop {
                line.clear();
                match reader.read_until(b'\n', &mut line).await {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        if line.len() > CONTROL_RESPONSE_LIMIT_BYTES {
                            break;
                        }
                        let line = line.strip_suffix(b"\n").unwrap_or(&line);
                        if line.iter().all(u8::is_ascii_whitespace) {
                            continue;
                        }
                        let message = serde_json::from_slice(line)
                            .unwrap_or_else(|_| json!({ "raw": String::from_utf8_lossy(line) }));
                        if sender.send(message).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        Ok(ClaudeSubscription {
            messages,
            abort: task.abort_handle(),
        })
    }
}

pub struct ClaudeSubscription {
    pub messages: broadcast::Receiver<Value>,
    abort: AbortHandle,
}

impl ClaudeSubscription {
    pub fn stop(&self) {
        self.abort.abort();
    }

    pub fn abort_handle(&self) -> AbortHandle {
        self.abort.clone()
    }
}

impl Drop for ClaudeSubscription {
    fn drop(&mut self) {
        self.abort.abort();
    }
}

#[derive(Clone, Debug, Default)]
pub struct ClaudeControlSockProvider {
    client: ClaudeControlClient,
}

impl ClaudeControlSockProvider {
    pub fn new(client: ClaudeControlClient) -> Self {
        Self { client }
    }

    pub fn client(&self) -> &ClaudeControlClient {
        &self.client
    }
}

#[async_trait]
impl AiSessionControlProvider for ClaudeControlSockProvider {
    fn agent(&self) -> &str {
        "claude"
    }

    fn interrupt_preserves_turn(&self) -> bool {
        true
    }

    fn session_actions_for(&self, session: &AiSession, status: Option<&str>) -> Value {
        json!({
            "send": true,
            "interrupt": matches!(status, Some("running" | "waiting")),
            "approval": false,
            "rename": session.app_session_id.is_some(),
        })
    }

    fn capability(&self) -> AiSessionProviderCapability {
        AiSessionProviderCapability {
            agent: "claude".to_string(),
            actions: AiSessionProviderActions {
                create: false,
                send: true,
                queue: true,
                steer: false,
                interrupt: true,
                archive: true,
                history_resume: None,
                delete: false,
                fork: false,
                rename: false,
                approval_decisions: Vec::new(),
                side_chat: None,
            },
            permission_modes: Vec::new(),
            timeline: AiSessionProviderTimelineCapabilities::default(),
            model_selection: Some(AiSessionModelSelectionCapabilities {
                stable_identity: true,
                ..Default::default()
            }),
            reasoning_effort: Some(AiSessionReasoningEffortCapabilities::default()),
            hierarchy: Some(AiSessionHierarchyCapabilities {
                subagents: false,
                next_input_suggestion: false,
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
    ) -> Result<controlled_instance_protocol::AiSessionMentionCatalog, ProviderError> {
        claude_skill_catalog(session)
    }

    async fn start_message(
        &self,
        session: &AiSession,
        input: ProviderMessage,
    ) -> Result<ProviderAction, ProviderError> {
        let short = claude_short(session)?;
        let socket_path = claude_socket_for_session(session);
        let message = claude_message_text(session, &input)?;
        let response = self
            .client
            .reply(short, &message, &socket_path)
            .await
            .map_err(send_error)?;
        ensure_control_success(&response, "AI_SESSION_SEND_FAILED", "Claude reply failed")?;
        // The daemon acknowledges bytes, without an upstream turn identity.
        // Its accepted prompt still owns a local conversation turn immediately.
        Ok(ProviderAction {
            turn_id: Some(format!(
                "turn_{}",
                &uuid::Uuid::new_v4().simple().to_string()[..20]
            )),
            ..ProviderAction::simple("send")
        })
    }

    async fn interrupt(&self, session: &AiSession) -> Result<ProviderAction, ProviderError> {
        let short = claude_short(session)?;
        let socket_path = claude_socket_for_session(session);
        let response = self
            .client
            .kill(short, "SIGTERM", &socket_path)
            .await
            .map_err(|error| {
                ProviderError::new("AI_SESSION_INTERRUPT_FAILED", error.to_string(), 400)
            })?;
        ensure_control_success(
            &response,
            "AI_SESSION_INTERRUPT_FAILED",
            "Claude interrupt failed",
        )?;
        Ok(ProviderAction::simple("interrupt"))
    }

    async fn resolve_approval(
        &self,
        _session: &AiSession,
        _decision: &str,
        _observe: &crate::provider::ProviderApprovalObserver<'_>,
    ) -> Result<ProviderAction, ProviderError> {
        Err(ProviderError::new(
            "AI_SESSION_APPROVAL_UNSUPPORTED",
            "Claude daemon sessions do not expose structured approval control.",
            400,
        ))
    }

    async fn archive_session(&self, _provider_session_id: &str) -> Result<(), ProviderError> {
        Ok(())
    }

    async fn unsubscribe_session(&self, _provider_session_id: &str) -> Result<(), ProviderError> {
        Ok(())
    }
}

pub fn claude_control_socket_path_from_env() -> PathBuf {
    controlled_instance_core::claude::control_socket_path_from_env()
}

pub fn claude_control_socket_path(
    environment: &std::collections::BTreeMap<String, String>,
) -> PathBuf {
    controlled_instance_core::claude::control_socket_path(environment)
}

fn validate_short(short: &str) -> Result<(), ClaudeControlError> {
    if short.len() == 8
        && short
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        Ok(())
    } else {
        Err(ClaudeControlError::InvalidShort(short.to_string()))
    }
}

fn claude_short(session: &AiSession) -> Result<&str, ProviderError> {
    let short = session
        .provider_meta
        .as_ref()
        .and_then(Value::as_object)
        .and_then(|meta| meta.get("short"))
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            ProviderError::new(
                "AI_SESSION_CLAUDE_SHORT_NOT_FOUND",
                "Claude session is not bound to a daemon worker.",
                400,
            )
        })?;
    Ok(short)
}

fn claude_socket_for_session(session: &AiSession) -> PathBuf {
    session
        .provider_meta
        .as_ref()
        .and_then(Value::as_object)
        .and_then(|meta| meta.get("controlSock"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(claude_control_socket_path_from_env)
}

fn claude_message_text(
    session: &AiSession,
    input: &ProviderMessage,
) -> Result<String, ProviderError> {
    let references = resolve_references(session, &input.references, true)?;
    if references
        .all
        .iter()
        .any(|reference| matches!(reference.kind.as_str(), "app" | "plugin"))
    {
        return Err(ProviderError::new(
            "AI_SESSION_REFERENCES_UNSUPPORTED",
            "Claude sessions only support skill, file, and directory references.",
            400,
        ));
    }
    let skill_names = if references
        .all
        .iter()
        .any(|reference| reference.kind == "skill")
    {
        let catalog = claude_skill_catalog(session)?;
        let available = catalog
            .candidates
            .iter()
            .map(|candidate| candidate.path.as_str())
            .collect::<std::collections::HashSet<_>>();
        for reference in references
            .all
            .iter()
            .filter(|reference| reference.kind == "skill")
        {
            if !available.contains(reference.path.as_str()) {
                return Err(ProviderError::new(
                    "AI_SESSION_REFERENCE_UNAVAILABLE",
                    format!(
                        "skill reference is not available in the current Claude session: {}",
                        reference.name
                    ),
                    409,
                ));
            }
        }
        skill_invocation_names(&catalog, &references.all)
    } else {
        Vec::new()
    };
    let mut image_count = 0usize;
    let mut file_count = 0usize;
    for attachment in &input.attachments {
        match attachment.meta.kind {
            AiSessionAttachmentKind::Image => image_count += 1,
            AiSessionAttachmentKind::File => file_count += 1,
        }
    }
    let mut image_index = 0usize;
    let mut file_index = 0usize;
    let mut paths = Vec::with_capacity(input.attachments.len());
    for attachment in &input.attachments {
        if attachment.path.as_os_str().is_empty() {
            return Err(ProviderError::new(
                "AI_SESSION_ATTACHMENT_CONTENT_MISSING",
                format!("Attachment content path is missing: {}", attachment.meta.id),
                400,
            ));
        }
        let metadata = std::fs::metadata(&attachment.path).map_err(|_| {
            ProviderError::new(
                "AI_SESSION_ATTACHMENT_CONTENT_MISSING",
                format!(
                    "Attachment content does not exist: {}",
                    attachment.path.display()
                ),
                400,
            )
        })?;
        if !metadata.is_file() {
            return Err(ProviderError::new(
                "AI_SESSION_ATTACHMENT_CONTENT_MISSING",
                format!(
                    "Attachment content is not a file: {}",
                    attachment.path.display()
                ),
                400,
            ));
        }
        let (label, index) = match attachment.meta.kind {
            AiSessionAttachmentKind::Image => {
                image_index += 1;
                ("图片", (image_count > 1).then_some(image_index))
            }
            AiSessionAttachmentKind::File => {
                file_index += 1;
                ("文件", (file_count > 1).then_some(file_index))
            }
        };
        paths.push(format!(
            "{label}{}路径：{}",
            index.map(|value| value.to_string()).unwrap_or_default(),
            attachment.path.display()
        ));
    }
    let mut message = append_reference_paths(&input.message, &references.workspace);
    message = append_skill_invocations(&message, &skill_names);
    if !paths.is_empty() {
        message = message.trim().to_string();
        if !message.is_empty() {
            message.push_str("\n\n");
        }
        message.push_str(&paths.join("\n"));
    }
    if !message.ends_with('\n') {
        message.push('\n');
    }
    Ok(message)
}

fn control_response_error(response: &Value) -> ClaudeControlError {
    let code = response
        .get("code")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let error = response
        .get("error")
        .and_then(Value::as_str)
        .unwrap_or(code);
    ClaudeControlError::Connection(error.to_string())
}

fn ensure_control_success(response: &Value, code: &str, prefix: &str) -> Result<(), ProviderError> {
    if response.get("ok").and_then(Value::as_bool) == Some(true) {
        return Ok(());
    }
    let response_code = response
        .get("code")
        .and_then(Value::as_str)
        .filter(|code| !code.is_empty())
        .unwrap_or("unknown");
    let message = response
        .get("error")
        .and_then(Value::as_str)
        .filter(|message| !message.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| format!("{prefix}: {response_code}"));
    Err(ProviderError::new(code, message, 400))
}

fn send_error(error: ClaudeControlError) -> ProviderError {
    ProviderError::new("AI_SESSION_SEND_FAILED", error.to_string(), 400)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::AiSessionReference;
    use controlled_instance_core::local_ipc::bind as bind_local_ipc;
    use controlled_instance_protocol::{
        AiSessionMessageAttachmentMeta, AiSessionMessageAttachmentSourceType,
    };
    use std::{collections::BTreeMap, fs};
    use tempfile::TempDir;

    fn session(short: &str, socket: &Path) -> AiSession {
        AiSession {
            id: "ses_0000000000001".to_string(),
            agent: "claude".to_string(),
            creation_source: "app-session".to_string(),
            app_session_id: Some("aps_0000000000001".to_string()),
            app_id: Some("claude".to_string()),
            provider_session_id: Some("provider-session".to_string()),
            lineage: None,
            provider_meta: Some(json!({
                "short": short,
                "controlSock": socket.display().to_string(),
            })),
            model_selection: None,
            reasoning_effort: None,
            story_id: None,
            app_binding_keys: None,
            color_tags: None,
            pinned: false,
            actions: None,
            active_turn_id: None,
            title: None,
            cwd: Some("/workspace".to_string()),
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
            started_at: String::new(),
            updated_at: String::new(),
            completed_at: None,
            error: None,
            counters: Default::default(),
            queue: Default::default(),
            unread: false,
            next_input_suggestion: None,
            next_input_suggestion_error: None,
        }
    }

    #[test]
    fn capability_advertises_skills_but_not_plugins_or_apps() {
        let provider = ClaudeControlSockProvider::new(ClaudeControlClient::new());
        assert_eq!(
            provider.capability().mentions,
            Some(AiSessionMentionCapabilities::workspace_and_skills())
        );
    }

    #[test]
    fn skill_references_project_to_slash_invocations_without_truncating_plain_messages() {
        let root = TempDir::new().expect("tempdir");
        let skill = root.path().join(".claude/skills/docs");
        fs::create_dir_all(&skill).expect("skill directory");
        fs::write(
            skill.join("SKILL.md"),
            "---\nname: docs\ndescription: Read docs\n---\n",
        )
        .expect("skill");
        let mut current = session("a1b2c3d4", &root.path().join("socket"));
        current.cwd = Some(root.path().display().to_string());
        let skill_path = fs::canonicalize(skill.join("SKILL.md"))
            .expect("canonical skill")
            .display()
            .to_string();
        let input = |message: &str, references: Vec<AiSessionReference>| ProviderMessage {
            message: message.to_string(),
            attachments: Vec::new(),
            references,
            permission_mode: None,
            message_id: None,
            user_message_attachments: Vec::new(),
            story_agent_tools: None,
        };

        assert_eq!(
            claude_message_text(
                &current,
                &input(
                    "Review this",
                    vec![AiSessionReference {
                        kind: "skill".to_string(),
                        name: "docs".to_string(),
                        path: skill_path.clone(),
                    }],
                ),
            )
            .expect("skill message"),
            "/docs\n\nReview this\n"
        );
        assert_eq!(
            claude_message_text(&current, &input("  plain  ", Vec::new())).expect("plain message"),
            "  plain  \n"
        );
        for (kind, path) in [("plugin", "plugin://docs"), ("app", "app://docs")] {
            let error = claude_message_text(
                &current,
                &input(
                    "Unsupported",
                    vec![AiSessionReference {
                        kind: kind.to_string(),
                        name: "docs".to_string(),
                        path: path.to_string(),
                    }],
                ),
            )
            .expect_err("unsupported reference");
            assert_eq!(error.code, "AI_SESSION_REFERENCES_UNSUPPORTED");
        }
    }

    async fn fake_socket(
        root: &TempDir,
        responses: Vec<Value>,
    ) -> (PathBuf, tokio::task::JoinHandle<Vec<Value>>) {
        let path = root.path().join("control.sock");
        let endpoint = LocalIpcEndpoint::explicit(&path).expect("endpoint");
        endpoint.prepare().expect("prepare");
        let mut listener = bind_local_ipc(&endpoint).expect("bind");
        let handle = tokio::spawn(async move {
            let mut requests = Vec::new();
            for response in responses {
                let stream = listener.accept().await.expect("accept");
                let mut reader = BufReader::new(stream);
                let mut line = String::new();
                reader.read_line(&mut line).await.expect("read");
                requests.push(serde_json::from_str(line.trim()).expect("request json"));
                let mut stream = reader.into_inner();
                stream
                    .write_all(format!("{}\n", response).as_bytes())
                    .await
                    .expect("write");
            }
            requests
        });
        (path, handle)
    }

    #[test]
    fn socket_path_honors_override_and_default_layout() {
        let mut environment = BTreeMap::new();
        environment.insert(
            "CLAUDE_CONTROL_SOCK".to_string(),
            "/tmp/custom.sock".to_string(),
        );
        assert_eq!(
            claude_control_socket_path(&environment),
            PathBuf::from("/tmp/custom.sock")
        );

        environment.remove("CLAUDE_CONTROL_SOCK");
        environment.insert("HOME".to_string(), "/home/test".to_string());
        let path = claude_control_socket_path(&environment);
        assert!(path.starts_with(format!("/tmp/cc-daemon-{}", test_uid())));
        assert_eq!(
            path.file_name().and_then(|value| value.to_str()),
            Some("control.sock")
        );
        let hash = path
            .parent()
            .and_then(Path::file_name)
            .and_then(|value| value.to_str())
            .expect("hash");
        assert_eq!(hash.len(), 8);
        assert!(hash.bytes().all(|byte| byte.is_ascii_hexdigit()));
    }

    #[tokio::test]
    async fn list_jobs_sends_protocol_and_decodes_jobs() {
        let root = TempDir::new().expect("tempdir");
        let (socket, server) = fake_socket(
            &root,
            vec![json!({
                "ok": true,
                "jobs": [{ "short": "a1b2c3d4", "sessionId": "provider-session", "state": "working", "pid": "123", "futureMetadata": { "version": 2 } }]
            })],
        )
        .await;
        let jobs = ClaudeControlClient::with_timeout(Duration::from_secs(1))
            .list_jobs_at(&socket)
            .await
            .expect("list");
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].session_id.as_deref(), Some("provider-session"));
        assert_eq!(jobs[0].pid, Some(123));
        let requests = server.await.expect("server");
        assert_eq!(requests[0]["proto"], 1);
        assert_eq!(requests[0]["op"], "list");
    }

    #[test]
    fn attachment_messages_match_shared_node_fixtures() {
        let fixtures: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/claude-projection-parity.json"
        ))
        .expect("fixtures");
        let root = TempDir::new().expect("tempdir");
        let path = root.path().join("attachment.txt");
        std::fs::write(&path, b"content").expect("file");
        for fixture in fixtures["messages"].as_array().expect("messages") {
            let input = ProviderMessage {
                message: fixture["message"].as_str().expect("message").to_string(),
                attachments: fixture["files"]
                    .as_array()
                    .expect("files")
                    .iter()
                    .map(|file| crate::ProviderAttachment {
                        meta: AiSessionMessageAttachmentMeta {
                            id: "att_parity".to_string(),
                            kind: serde_json::from_value(file["kind"].clone()).expect("kind"),
                            name: "attachment.txt".to_string(),
                            mime: "text/plain".to_string(),
                            size: 7,
                            source_type: AiSessionMessageAttachmentSourceType::RuntimePath,
                        },
                        path: path.clone(),
                        source: crate::ProviderAttachmentSource::RuntimePath,
                        runtime_path: Some(path.clone()),
                    })
                    .collect(),
                references: Vec::new(),
                permission_mode: None,
                message_id: None,
                user_message_attachments: Vec::new(),
                story_agent_tools: None,
            };
            let expected = fixture["expected"]
                .as_str()
                .expect("expected")
                .replace("/attachment.txt", &path.display().to_string());
            assert_eq!(
                claude_message_text(&session("a1b2c3d4", &root.path().join("socket")), &input)
                    .expect("message"),
                expected,
                "{}",
                fixture["name"]
            );
        }
    }

    #[tokio::test]
    async fn control_operations_reject_invalid_shorts_before_connecting() {
        let root = TempDir::new().expect("tempdir");
        let socket = root.path().join("missing.sock");
        let client = ClaudeControlClient::with_timeout(Duration::from_secs(1));
        for short in [
            "",
            "A1B2C3D4",
            "a1b2c3d",
            "a1b2c3d45",
            "a1b2c3dg",
            " a1b2c3d4 ",
        ] {
            assert!(
                matches!(
                    client.has_job(short, &socket).await,
                    Err(ClaudeControlError::InvalidShort(_))
                ),
                "has {short:?}"
            );
            assert!(
                matches!(
                    client.reply(short, "hello", &socket).await,
                    Err(ClaudeControlError::InvalidShort(_))
                ),
                "reply {short:?}"
            );
            assert!(
                matches!(
                    client.kill(short, "SIGTERM", &socket).await,
                    Err(ClaudeControlError::InvalidShort(_))
                ),
                "kill {short:?}"
            );
            assert!(
                matches!(
                    client.subscribe(short, &socket, None).await,
                    Err(ClaudeControlError::InvalidShort(_))
                ),
                "subscribe {short:?}"
            );
        }
    }

    #[test]
    fn workspace_references_are_projected_into_the_daemon_reply() {
        let root = TempDir::new().expect("tempdir");
        let cwd = root.path().join("workspace");
        std::fs::create_dir_all(cwd.join("src").join("nested")).expect("directory");
        std::fs::write(cwd.join("src").join("main.ts"), "export {};\n").expect("file");
        let mut session = session("a1b2c3d4", &root.path().join("socket"));
        session.cwd = Some(cwd.to_string_lossy().into_owned());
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

        assert_eq!(
            claude_message_text(&session, &input).expect("message"),
            "Review these\n\n文件路径：src/main.ts\n目录路径：src/nested\n"
        );
    }

    #[test]
    fn resource_dispatch_context_reaches_claude_as_text_without_native_mentions() {
        let root = TempDir::new().expect("tempdir");
        let session = session("a1b2c3d4", &root.path().join("socket"));
        let context = "[Referenced resources - metadata only]\nTerminal: Build terminal\n- reference: terminal://ins_resource_dispatch/app_build\n[/Referenced resources]";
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

        assert_eq!(
            claude_message_text(&session, &input).expect("resource context message"),
            format!("{message}\n")
        );
    }

    #[tokio::test]
    async fn control_errors_match_shared_node_fixtures() {
        let fixtures: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/claude-projection-parity.json"
        ))
        .expect("fixtures");
        for fixture in fixtures["errors"].as_array().expect("errors") {
            let action = fixture["action"].as_str().expect("action");
            let root = TempDir::new().expect("tempdir");
            if action == "steer" {
                let socket = root.path().join("unsupported.sock");
                let session = session("a1b2c3d4", &socket);
                let provider = ClaudeControlSockProvider::new(ClaudeControlClient::with_timeout(
                    Duration::from_secs(1),
                ));
                let input = ProviderMessage {
                    message: "hello".to_string(),
                    attachments: Vec::new(),
                    references: Vec::new(),
                    permission_mode: None,
                    message_id: None,
                    user_message_attachments: Vec::new(),
                    story_agent_tools: None,
                };
                let error = provider
                    .steer_message(&session, input)
                    .await
                    .expect_err("unsupported steer");
                assert_eq!(
                    json!({"code":error.code,"message":error.message}),
                    fixture["expected"],
                    "{action}"
                );
                continue;
            }
            let (socket, server) = fake_socket(&root, vec![fixture["response"].clone()]).await;
            let session = session("a1b2c3d4", &socket);
            let provider = ClaudeControlSockProvider::new(ClaudeControlClient::with_timeout(
                Duration::from_secs(1),
            ));
            let input = ProviderMessage {
                message: "hello".to_string(),
                attachments: Vec::new(),
                references: Vec::new(),
                permission_mode: None,
                message_id: None,
                user_message_attachments: Vec::new(),
                story_agent_tools: None,
            };
            let result = match action {
                "send" => provider.start_message(&session, input).await,
                "interrupt" => provider.interrupt(&session).await,
                _ => unreachable!("unsupported action {action}"),
            };
            let error = result.expect_err("failure");
            assert_eq!(
                json!({"code":error.code,"message":error.message}),
                fixture["expected"],
                "{}",
                fixture["action"]
            );
            server.await.expect("server");
        }
    }

    #[tokio::test]
    async fn optional_job_metadata_does_not_discard_the_worker() {
        let fixtures: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/claude-projection-parity.json"
        ))
        .expect("fixtures");
        let root = TempDir::new().expect("tempdir");
        let job = &fixtures["discovery"]
            .as_array()
            .expect("discovery")
            .iter()
            .find(|fixture| fixture["name"] == "optional-job-metadata-invalid")
            .expect("case")["job"];
        let (socket, server) = fake_socket(&root, vec![json!({"ok":true,"jobs":[job]})]).await;
        let jobs = ClaudeControlClient::with_timeout(Duration::from_secs(1))
            .list_jobs_at(&socket)
            .await
            .expect("jobs");
        assert_eq!(
            jobs.len(),
            1,
            "malformed optional diagnostics must not remove a known worker"
        );
        assert_eq!(jobs[0].short.as_deref(), Some("a1b2c3d4"));
        assert_eq!(jobs[0].state.as_deref(), Some("waiting"));
        assert_eq!(jobs[0].pid, None);
        server.await.expect("server");
    }

    #[tokio::test]
    async fn provider_appends_attachment_paths_and_newline() {
        let root = TempDir::new().expect("tempdir");
        let attachment = root.path().join("image.png");
        std::fs::write(&attachment, b"png").expect("attachment");
        let (socket, server) = fake_socket(&root, vec![json!({ "ok": true })]).await;
        let session = session("a1b2c3d4", &socket);
        let message = ProviderMessage {
            message: "  describe this  ".to_string(),
            attachments: vec![crate::ProviderAttachment {
                meta: AiSessionMessageAttachmentMeta {
                    id: "att_0000000000001".to_string(),
                    kind: AiSessionAttachmentKind::Image,
                    name: "image.png".to_string(),
                    mime: "image/png".to_string(),
                    size: 3,
                    source_type: AiSessionMessageAttachmentSourceType::RuntimePath,
                },
                path: attachment.clone(),
                source: crate::ProviderAttachmentSource::RuntimePath,
                runtime_path: Some(attachment.clone()),
            }],
            references: Vec::new(),
            permission_mode: None,
            message_id: Some("msg_0000000000001".to_string()),
            user_message_attachments: Vec::new(),
            story_agent_tools: None,
        };
        let action = ClaudeControlSockProvider::new(ClaudeControlClient::with_timeout(
            Duration::from_secs(1),
        ))
        .start_message(&session, message)
        .await
        .expect("send");
        assert_eq!(action.action, "send");
        let requests = server.await.expect("server");
        assert_eq!(requests[0]["op"], "reply");
        assert_eq!(requests[0]["short"], "a1b2c3d4");
        assert_eq!(
            requests[0]["text"],
            format!("describe this\n\n图片路径：{}\n", attachment.display())
        );
    }

    #[tokio::test]
    async fn invalid_short_and_control_errors_are_structured() {
        let root = TempDir::new().expect("tempdir");
        let (socket, server) = fake_socket(
            &root,
            vec![json!({ "ok": false, "code": "ENOENT", "error": "missing worker" })],
        )
        .await;
        let valid_session = session("a1b2c3d4", &socket);
        let error = ClaudeControlSockProvider::new(ClaudeControlClient::with_timeout(
            Duration::from_secs(1),
        ))
        .start_message(
            &valid_session,
            ProviderMessage {
                message: "hello".to_string(),
                attachments: Vec::new(),
                references: Vec::new(),
                permission_mode: None,
                message_id: None,
                user_message_attachments: Vec::new(),
                story_agent_tools: None,
            },
        )
        .await
        .expect_err("control error");
        assert_eq!(error.code, "AI_SESSION_SEND_FAILED");
        assert_eq!(error.message, "missing worker");
        assert!(server.await.is_ok());

        let invalid = session("", &socket);
        let error = ClaudeControlSockProvider::new(ClaudeControlClient::with_timeout(
            Duration::from_secs(1),
        ))
        .start_message(
            &invalid,
            ProviderMessage {
                message: "hello".to_string(),
                attachments: Vec::new(),
                references: Vec::new(),
                permission_mode: None,
                message_id: None,
                user_message_attachments: Vec::new(),
                story_agent_tools: None,
            },
        )
        .await
        .expect_err("missing short");
        assert_eq!(error.code, "AI_SESSION_CLAUDE_SHORT_NOT_FOUND");
    }

    #[tokio::test]
    async fn subscribe_keeps_frames_that_arrive_in_one_read() {
        use tokio::io::AsyncWriteExt;

        let root = TempDir::new().expect("tempdir");
        let socket = root.path().join("control.sock");
        let endpoint = LocalIpcEndpoint::explicit(&socket).expect("endpoint");
        endpoint.prepare().expect("prepare");
        let mut listener = bind_local_ipc(&endpoint).expect("bind");
        let server = tokio::spawn(async move {
            let stream = listener.accept().await.expect("accept");
            let mut line = String::new();
            let mut reader = BufReader::new(stream);
            reader.read_line(&mut line).await.expect("request");
            let mut stream = reader.into_inner();
            stream
                .write_all(b"{\"type\":\"state\",\"state\":\"waiting\"}\n{\"type\":\"settled\",\"outcome\":\"done\"}\n")
                .await
                .expect("frames");
        });
        let client = ClaudeControlClient::with_timeout(Duration::from_secs(1));
        let mut subscription = client
            .subscribe("a1b2c3d4", &socket, Some(4096))
            .await
            .expect("subscribe");
        let first = subscription.messages.recv().await.expect("first");
        let second = subscription.messages.recv().await.expect("second");
        assert_eq!(first["state"], "waiting");
        assert_eq!(second["outcome"], "done");
        server.await.expect("server");
    }

    fn test_uid() -> u32 {
        #[cfg(unix)]
        {
            unsafe { libc::getuid() }
        }
        #[cfg(not(unix))]
        {
            0
        }
    }
}

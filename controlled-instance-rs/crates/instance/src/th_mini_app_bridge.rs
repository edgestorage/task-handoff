use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use controlled_instance_workspace::{file_access_scope_mode, instance_workspace_root};

use base64::Engine as _;
use chrono::{DateTime, SecondsFormat, Utc};
use controlled_instance_ai_session::{
    AiSession, AiSessionController, AiSessionCreateInput, AiSessionMessageInput,
    AiSessionPermissionMode, AiSessionRuntime, AiSessionRuntimePathInput,
};
use controlled_instance_protocol::{
    ThMiniAppBackendStatus, ThMiniAppBridgeBinding, ThMiniAppBridgeCancelInput,
    ThMiniAppBridgeCancelResult, ThMiniAppBridgeCapabilities, ThMiniAppBridgeDebugInvokeResult,
    ThMiniAppBridgeErrorCode, ThMiniAppBridgeInvokeInput, ThMiniAppBridgeInvokeResult,
    ThMiniAppBridgeSession, ThMiniAppCapability, ThMiniAppCapabilityStatus,
    ThMiniAppDebugHostCallOutcome, ThMiniAppEngineCapability, ThMiniAppError, ThMiniAppErrorCode,
    ThMiniAppInvokeOptions, ThMiniAppMethodDescriptor, TH_MINI_APP_BRIDGE_SESSION_TTL_MS,
    TH_MINI_APP_MAX_OUTPUT_BYTES, TH_MINI_APP_MAX_TIMEOUT_MS,
};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use thiserror::Error;
use tokio::sync::watch;

use crate::{
    th_mini_app_debug_trace::{SharedThMiniAppDebugTrace, ThMiniAppDebugTraceCollector},
    th_mini_app_executor::{
        ThMiniAppExecutionRequest, ThMiniAppHostCallHandler, ThMiniAppNodeExecutor,
    },
    th_mini_apps::{ThMiniAppBackendMethod, ThMiniAppBackendPackage, ThMiniAppPackageStore},
};

const TH_MINI_APP_MAX_INPUT_BYTES: usize = 1024 * 1024;
const TH_MINI_APP_MAX_READ_BYTES: u64 = 8 * 1024 * 1024;
const TH_MINI_APP_MAX_WRITE_BYTES: u64 = 4 * 1024 * 1024;
const TH_MINI_APP_MAX_DIRECTORY_ENTRIES: usize = 2_000;
const TH_MINI_APP_MAX_TEXT_CHARS: usize = 8_000;
const TH_MINI_APP_MAX_CONCURRENT_INVOCATIONS: usize = 16;
const TH_MINI_APP_MAX_CONCURRENT_INVOCATIONS_PER_APP: usize = 4;
const TH_MINI_APP_IDEMPOTENCY_TTL: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, Error)]
#[error("{message}")]
pub struct ThMiniAppBridgeError {
    pub code: ThMiniAppBridgeErrorCode,
    pub message: String,
    pub path: Option<String>,
}

impl ThMiniAppBridgeError {
    pub fn new(code: ThMiniAppBridgeErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            path: None,
        }
    }

    pub fn at(
        code: ThMiniAppBridgeErrorCode,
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
            ThMiniAppBridgeErrorCode::BridgeSessionNotFound => 404,
            ThMiniAppBridgeErrorCode::BridgeSessionExpired
            | ThMiniAppBridgeErrorCode::BridgeCapabilityDenied
            | ThMiniAppBridgeErrorCode::BridgeFeatureDisabled => 403,
            ThMiniAppBridgeErrorCode::BridgeRevisionMismatch
            | ThMiniAppBridgeErrorCode::BridgeSessionConflict
            | ThMiniAppBridgeErrorCode::BridgePackageMismatch
            | ThMiniAppBridgeErrorCode::BridgeExecutionFailed => 409,
        }
    }
}

#[derive(Clone)]
struct StoredBridgeSession {
    binding: ThMiniAppBridgeBinding,
    session: ThMiniAppBridgeSession,
    backend: Option<ThMiniAppBackendPackage>,
    workspace_root: Option<PathBuf>,
    app_data_root: PathBuf,
    storage_file: PathBuf,
    expires_at: DateTime<Utc>,
}

#[derive(Clone)]
struct ActiveInvocation {
    actor_ref: String,
    app_id: String,
    revision: u64,
    backend_digest: String,
    cancelled: Arc<AtomicBool>,
}

#[derive(Clone)]
struct IdempotencyEntry {
    fingerprint: String,
    expires_at: DateTime<Utc>,
    started: Arc<AtomicBool>,
    sender: watch::Sender<Option<Result<Value, ThMiniAppError>>>,
}

pub struct ThMiniAppBridgeController {
    instance_id: String,
    workspace_root: Option<PathBuf>,
    data_root: PathBuf,
    storage_root: PathBuf,
    ai_sessions: Arc<AiSessionRuntime>,
    ai_session_controller: Arc<AiSessionController>,
    executor: ThMiniAppNodeExecutor,
    enabled: bool,
    debug_enabled: bool,
    ttl: Duration,
    sessions: Mutex<HashMap<String, StoredBridgeSession>>,
    active: Mutex<HashMap<String, ActiveInvocation>>,
    idempotency: Mutex<HashMap<String, IdempotencyEntry>>,
    storage_lock: Mutex<()>,
}

impl ThMiniAppBridgeController {
    pub fn new(
        instance_id: String,
        workspace_root: PathBuf,
        data_root: PathBuf,
        storage_root: PathBuf,
        ai_sessions: Arc<AiSessionRuntime>,
        ai_session_controller: Arc<AiSessionController>,
    ) -> Self {
        let workspace_root = fs::canonicalize(&workspace_root)
            .ok()
            .filter(|path| path.is_dir());
        Self {
            instance_id,
            workspace_root,
            data_root,
            storage_root,
            ai_sessions,
            ai_session_controller,
            executor: ThMiniAppNodeExecutor::discover(),
            enabled: std::env::var("TASK_HANDOFF_TH_MINI_APPS_ENABLED").as_deref() == Ok("1"),
            debug_enabled: !matches!(
                std::env::var("TASK_HANDOFF_TH_MINI_APP_DEBUG_ENABLED")
                    .unwrap_or_default()
                    .trim()
                    .to_ascii_lowercase()
                    .as_str(),
                "0" | "false" | "no" | "off"
            ),
            ttl: Duration::from_millis(TH_MINI_APP_BRIDGE_SESSION_TTL_MS),
            sessions: Mutex::new(HashMap::new()),
            active: Mutex::new(HashMap::new()),
            idempotency: Mutex::new(HashMap::new()),
            storage_lock: Mutex::new(()),
        }
    }

    #[cfg(test)]
    pub(crate) fn with_feature_enabled(mut self, enabled: bool) -> Self {
        self.enabled = enabled;
        self
    }

    #[cfg(test)]
    pub(crate) fn with_debug_enabled(mut self, enabled: bool) -> Self {
        self.debug_enabled = enabled;
        self
    }

    pub fn enabled(&self) -> bool {
        self.enabled
    }

    pub fn debug_enabled(&self) -> bool {
        self.debug_enabled
    }

    pub fn engine_capabilities(&self) -> Vec<ThMiniAppEngineCapability> {
        vec![self.executor.engine_capability()]
    }

    pub fn capabilities(&self) -> controlled_instance_protocol::ThMiniAppCapabilities {
        if !self.enabled {
            return controlled_instance_protocol::ThMiniAppCapabilities::unsupported();
        }
        controlled_instance_protocol::ThMiniAppCapabilities::supported(self.engine_capabilities())
    }

    pub fn start(
        &self,
        store: &mut ThMiniAppPackageStore,
        input: ThMiniAppBridgeBinding,
    ) -> Result<ThMiniAppBridgeSession, ThMiniAppBridgeError> {
        self.require_enabled()?;
        if let Some(previous) = self.require_optional(&input.session_id)? {
            if same_binding(&previous.binding, &input) {
                return Ok(previous.session);
            }
            return Err(ThMiniAppBridgeError::new(
                ThMiniAppBridgeErrorCode::BridgeSessionConflict,
                "Bridge session ID is already bound to another view.",
            ));
        }
        let (manifest, _) = store
            .read_manifest(&input.manifest_digest)
            .map_err(|cause| {
                ThMiniAppBridgeError::new(
                    ThMiniAppBridgeErrorCode::BridgePackageMismatch,
                    cause.message,
                )
            })?;
        store
            .read_frontend_delivery(&input.manifest_digest, &input.frontend_digest)
            .map_err(|cause| {
                ThMiniAppBridgeError::new(
                    ThMiniAppBridgeErrorCode::BridgePackageMismatch,
                    cause.message,
                )
            })?;
        if manifest.backend.is_some() != input.backend_digest.is_some() {
            return Err(ThMiniAppBridgeError::new(
                ThMiniAppBridgeErrorCode::BridgePackageMismatch,
                "The Bridge binding does not match the manifest backend package.",
            ));
        }
        let backend = input
            .backend_digest
            .as_deref()
            .map(|digest| store.read_backend_package(&input.manifest_digest, digest))
            .transpose()
            .map_err(|cause| {
                ThMiniAppBridgeError::new(
                    ThMiniAppBridgeErrorCode::BridgePackageMismatch,
                    cause.message,
                )
            })?;
        let app_data_root = self.app_data_root(&input.app_id)?;
        let storage_file = self.app_storage_file(&input.app_id)?;
        let backend_status = backend
            .as_ref()
            .map(|backend| self.backend_status(backend))
            .unwrap_or_else(unavailable_backend_status);
        let capabilities = ThMiniAppBridgeCapabilities {
            invoke: backend.is_some(),
            cancel: true,
            catalog: true,
        };
        let expires_at = Utc::now() + chrono::Duration::from_std(self.ttl).unwrap_or_default();
        let session = ThMiniAppBridgeSession {
            id: input.session_id.clone(),
            instance_id: self.instance_id.clone(),
            app_id: input.app_id.clone(),
            view_id: input.view_id.clone(),
            revision: input.revision,
            frontend_digest: input.frontend_digest.clone(),
            story_id: input.story_id.clone(),
            host_permissions: Some(manifest.effective_host_permissions()),
            frontend_tools: manifest.tools.map(|tools| {
                tools
                    .into_iter()
                    .filter_map(|tool| match tool {
                        crate::th_mini_apps::ThMiniAppAgentTool::Frontend { name, .. } => {
                            Some(name)
                        }
                        _ => None,
                    })
                    .collect()
            }),
            bridge: capabilities,
            backend: backend_status,
            expires_at: expires_at.to_rfc3339_opts(SecondsFormat::Millis, true),
        };
        self.sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(
                session.id.clone(),
                StoredBridgeSession {
                    binding: input,
                    session: session.clone(),
                    backend,
                    workspace_root: self.workspace_root.clone(),
                    app_data_root,
                    storage_file,
                    expires_at,
                },
            );
        Ok(session)
    }

    pub fn close(&self, binding: &ThMiniAppBridgeBinding) -> Result<bool, ThMiniAppBridgeError> {
        self.require_enabled()?;
        let mut sessions = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        sessions.retain(|_, session| session.expires_at > Utc::now());
        let Some(session) = sessions.get(&binding.session_id) else {
            return Ok(false);
        };
        if session.binding.actor_ref != binding.actor_ref {
            return Err(ThMiniAppBridgeError::new(
                ThMiniAppBridgeErrorCode::BridgeCapabilityDenied,
                "Bridge session belongs to another operator.",
            ));
        }
        if !same_close_binding(&session.binding, binding) {
            return Err(ThMiniAppBridgeError::new(
                ThMiniAppBridgeErrorCode::BridgeRevisionMismatch,
                "Bridge request does not match the bound App view.",
            ));
        }
        Ok(sessions.remove(&binding.session_id).is_some())
    }

    pub fn catalog(
        &self,
        binding: &ThMiniAppBridgeBinding,
    ) -> Result<ThMiniAppBackendStatus, ThMiniAppBridgeError> {
        self.require_enabled()?;
        let session = self.require_session(binding, |value| value.catalog)?;
        Ok(session.session.backend)
    }

    pub fn cancel(
        &self,
        binding: &ThMiniAppBridgeBinding,
        input: &ThMiniAppBridgeCancelInput,
    ) -> Result<ThMiniAppBridgeCancelResult, ThMiniAppBridgeError> {
        self.require_enabled()?;
        self.require_session(binding, |value| value.cancel)?;
        let active = self
            .active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let cancelled = active
            .get(&input.request_id)
            .filter(|active| {
                active.actor_ref == binding.actor_ref
                    && active.app_id == binding.app_id
                    && active.revision == binding.revision
                    && Some(active.backend_digest.as_str()) == binding.backend_digest.as_deref()
            })
            .map(|active| {
                active.cancelled.store(true, Ordering::SeqCst);
                true
            })
            .unwrap_or(false);
        Ok(ThMiniAppBridgeCancelResult { cancelled })
    }

    /// Cancels a private agent invocation whose caller disconnected before a result was returned.
    pub fn cancel_agent(&self, request_id: &str) -> bool {
        let active = self
            .active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        active
            .get(request_id)
            .map(|active| {
                active.cancelled.store(true, Ordering::SeqCst);
                true
            })
            .unwrap_or(false)
    }

    pub async fn invoke(
        self: &Arc<Self>,
        binding: &ThMiniAppBridgeBinding,
        input: ThMiniAppBridgeInvokeInput,
    ) -> Result<ThMiniAppBridgeInvokeResult, ThMiniAppBridgeError> {
        self.invoke_observed(binding, input, None).await
    }

    pub async fn invoke_debug(
        self: &Arc<Self>,
        binding: &ThMiniAppBridgeBinding,
        input: ThMiniAppBridgeInvokeInput,
    ) -> Result<ThMiniAppBridgeDebugInvokeResult, ThMiniAppBridgeError> {
        let trace: SharedThMiniAppDebugTrace = Arc::new(ThMiniAppDebugTraceCollector::default());
        let outcome = self
            .invoke_observed(binding, input, Some(trace.clone()))
            .await?;
        Ok(ThMiniAppBridgeDebugInvokeResult {
            outcome,
            trace: trace.snapshot(),
        })
    }

    /// Executes a manifest-declared backend agent tool without creating a
    /// frontend Bridge session. Input, output, capability, timeout, and
    /// concurrency checks reuse the normal invocation path.
    pub async fn invoke_agent_backend(
        self: &Arc<Self>,
        backend: crate::th_mini_apps::ThMiniAppBackendPackage,
        binding: ThMiniAppBridgeBinding,
        method: ThMiniAppBackendMethod,
        input: ThMiniAppBridgeInvokeInput,
    ) -> Result<Value, ThMiniAppError> {
        self.require_enabled().map_err(|error| {
            ThMiniAppError::new(ThMiniAppErrorCode::FeatureDisabled, error.message)
        })?;
        let app_data_root = self.app_data_root(&binding.app_id).map_err(|error| {
            ThMiniAppError::new(ThMiniAppErrorCode::BridgeRequestFailed, error.message)
        })?;
        let storage_file = self.app_storage_file(&binding.app_id).map_err(|error| {
            ThMiniAppError::new(ThMiniAppErrorCode::BridgeRequestFailed, error.message)
        })?;
        let backend_status = self.backend_status(&backend);
        let session = StoredBridgeSession {
            binding: binding.clone(),
            session: ThMiniAppBridgeSession {
                id: binding.session_id.clone(),
                instance_id: self.instance_id.clone(),
                app_id: binding.app_id.clone(),
                view_id: binding.view_id.clone(),
                revision: binding.revision,
                frontend_digest: binding.frontend_digest.clone(),
                story_id: binding.story_id.clone(),
                host_permissions: None,
                frontend_tools: None,
                bridge: ThMiniAppBridgeCapabilities {
                    invoke: true,
                    cancel: true,
                    catalog: true,
                },
                backend: backend_status,
                expires_at: (Utc::now() + chrono::Duration::from_std(self.ttl).unwrap_or_default())
                    .to_rfc3339_opts(SecondsFormat::Millis, true),
            },
            backend: Some(backend.clone()),
            workspace_root: self.workspace_root.clone(),
            app_data_root,
            storage_file,
            expires_at: Utc::now() + chrono::Duration::from_std(self.ttl).unwrap_or_default(),
        };
        self.invoke_inner(&session, &backend, method, input, None)
            .await
    }

    async fn invoke_observed(
        self: &Arc<Self>,
        binding: &ThMiniAppBridgeBinding,
        input: ThMiniAppBridgeInvokeInput,
        trace: Option<SharedThMiniAppDebugTrace>,
    ) -> Result<ThMiniAppBridgeInvokeResult, ThMiniAppBridgeError> {
        self.require_enabled()?;
        let session = self.require_session(binding, |value| value.invoke)?;
        let Some(backend) = session.backend.clone() else {
            return Ok(ThMiniAppBridgeInvokeResult::failure(
                input.request_id,
                Some(input.method),
                ThMiniAppError::new(
                    ThMiniAppErrorCode::BackendInvalid,
                    "This App has no backend package.",
                ),
            ));
        };
        let Some(method) = backend
            .manifest
            .methods
            .iter()
            .find(|method| method.id == input.method)
            .cloned()
        else {
            return Ok(ThMiniAppBridgeInvokeResult::failure(
                input.request_id,
                Some(input.method),
                ThMiniAppError::new(
                    ThMiniAppErrorCode::MethodNotFound,
                    "The requested backend method is not declared.",
                ),
            ));
        };
        let request_id = input.request_id.clone();
        let method_id = method.id.clone();
        let idempotency_key = input
            .options
            .as_ref()
            .and_then(|options| options.client_request_id.as_deref())
            .filter(|client_request_id| method.idempotent && !client_request_id.trim().is_empty())
            .map(str::trim)
            .map(ToString::to_string);
        let outcome = match idempotency_key {
            Some(client_request_id) => {
                self.invoke_idempotent(&session, &backend, method, input, &client_request_id, trace)
                    .await
            }
            None => {
                self.invoke_inner(&session, &backend, method, input, trace)
                    .await
            }
        };
        Ok(match outcome {
            Ok(result) => ThMiniAppBridgeInvokeResult::success(request_id, method_id, result),
            Err(cause) => ThMiniAppBridgeInvokeResult::failure(request_id, Some(method_id), cause),
        })
    }

    async fn invoke_idempotent(
        self: &Arc<Self>,
        session: &StoredBridgeSession,
        backend: &ThMiniAppBackendPackage,
        method: ThMiniAppBackendMethod,
        input: ThMiniAppBridgeInvokeInput,
        client_request_id: &str,
        trace: Option<SharedThMiniAppDebugTrace>,
    ) -> Result<Value, ThMiniAppError> {
        let key = format!(
            "{}\0{}\0{}\0{}",
            session.binding.app_id, session.binding.revision, method.id, client_request_id
        );
        let fingerprint = serde_json::to_vec(&json!({
            "backendDigest": backend.artifact.reference.digest,
            "input": input.input,
        }))
        .map(|bytes| hex::encode(Sha256::digest(bytes)))
        .map_err(|cause| th_mini_app_error(ThMiniAppErrorCode::InputInvalid, cause.to_string()))?;
        let entry = {
            let mut entries = self
                .idempotency
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            entries.retain(|_, entry| entry.expires_at > Utc::now());
            match entries.get(&key) {
                Some(entry) if entry.fingerprint != fingerprint => {
                    return Err(th_mini_app_error(
                        ThMiniAppErrorCode::IdempotencyConflict,
                        "The client request ID was already used for a different invocation.",
                    ));
                }
                Some(entry) => entry.clone(),
                None => {
                    let (sender, _) = watch::channel(None);
                    let entry = IdempotencyEntry {
                        fingerprint,
                        expires_at: Utc::now()
                            + chrono::Duration::from_std(TH_MINI_APP_IDEMPOTENCY_TTL)
                                .unwrap_or_default(),
                        started: Arc::new(AtomicBool::new(false)),
                        sender,
                    };
                    entries.insert(key, entry.clone());
                    entry
                }
            }
        };
        if entry.started.swap(true, Ordering::SeqCst) {
            let mut receiver = entry.sender.subscribe();
            loop {
                if let Some(result) = receiver.borrow().clone() {
                    return result;
                }
                if receiver.changed().await.is_err() {
                    return Err(th_mini_app_error(
                        ThMiniAppErrorCode::ProviderFailed,
                        "The idempotent invocation ended without a result.",
                    ));
                }
            }
        }
        let result = self
            .invoke_inner(session, backend, method, input, trace)
            .await;
        entry.sender.send_replace(Some(result.clone()));
        result
    }

    async fn invoke_inner(
        self: &Arc<Self>,
        session: &StoredBridgeSession,
        backend: &ThMiniAppBackendPackage,
        method: ThMiniAppBackendMethod,
        input: ThMiniAppBridgeInvokeInput,
        trace: Option<SharedThMiniAppDebugTrace>,
    ) -> Result<Value, ThMiniAppError> {
        let options = input.options.unwrap_or(ThMiniAppInvokeOptions {
            client_request_id: None,
            timeout_ms: None,
        });
        let input_bytes = serde_json::to_vec(&input.input)
            .map_err(|cause| {
                th_mini_app_error(ThMiniAppErrorCode::InputInvalid, cause.to_string())
            })?
            .len();
        if input_bytes > TH_MINI_APP_MAX_INPUT_BYTES {
            return Err(th_mini_app_error(
                ThMiniAppErrorCode::LimitExceeded,
                "The method input exceeds the size limit.",
            ));
        }
        validate_schema(&method.input_schema, &input.input).map_err(|cause| {
            th_mini_app_error(
                ThMiniAppErrorCode::InputInvalid,
                format!("The method input does not match its schema: {cause}"),
            )
        })?;
        let runtime = &backend.manifest.runtime;
        let Some(node) = runtime.node.as_ref() else {
            return Err(th_mini_app_error(
                ThMiniAppErrorCode::EngineUnavailable,
                "The backend does not declare the Node engine.",
            ));
        };
        if !self
            .executor
            .supports(&node.version_range, runtime.abi_version)
        {
            return Err(th_mini_app_error(
                ThMiniAppErrorCode::VersionMismatch,
                format!(
                    "The fixed Node runtime does not satisfy {} or ABI {}.",
                    node.version_range, runtime.abi_version
                ),
            ));
        }
        let timeout_ms = method
            .timeout_ms
            .min(options.timeout_ms.unwrap_or(method.timeout_ms))
            .min(TH_MINI_APP_MAX_TIMEOUT_MS)
            .max(1);
        let max_output_bytes = method
            .max_output_bytes
            .clamp(1, TH_MINI_APP_MAX_OUTPUT_BYTES);
        let cancelled = Arc::new(AtomicBool::new(false));
        let backend_digest = backend.artifact.reference.digest.clone();
        {
            let mut active = self
                .active
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if active.len() >= TH_MINI_APP_MAX_CONCURRENT_INVOCATIONS {
                return Err(th_mini_app_error(
                    ThMiniAppErrorCode::LimitExceeded,
                    "The host reached its concurrent invocation limit.",
                ));
            }
            let app_active = active
                .values()
                .filter(|active| active.app_id == session.binding.app_id)
                .count();
            if app_active >= TH_MINI_APP_MAX_CONCURRENT_INVOCATIONS_PER_APP {
                return Err(th_mini_app_error(
                    ThMiniAppErrorCode::LimitExceeded,
                    "This App reached its concurrent invocation limit.",
                ));
            }
            active.insert(
                input.request_id.clone(),
                ActiveInvocation {
                    actor_ref: session.binding.actor_ref.clone(),
                    app_id: session.binding.app_id.clone(),
                    revision: session.binding.revision,
                    backend_digest,
                    cancelled: cancelled.clone(),
                },
            );
        }

        let (available, operations) = method.effective_grants(
            backend.permission_mode,
            self.available_capabilities(session.workspace_root.as_deref()),
        );
        let allowed = Arc::new((available.clone(), operations));
        let host_self = self.clone();
        let host_session = session.clone();
        let host_trace = trace.clone();
        let host: ThMiniAppHostCallHandler = Arc::new(move |call| {
            let bridge = host_self.clone();
            let session = host_session.clone();
            let allowed = allowed.clone();
            let trace = host_trace.clone();
            Box::pin(async move {
                bridge
                    .handle_host_call(
                        &session,
                        &allowed.0,
                        allowed.1.as_deref(),
                        trace.as_deref(),
                        call,
                    )
                    .await
            })
        });
        let request = ThMiniAppExecutionRequest {
            request_id: input.request_id.clone(),
            app_id: session.binding.app_id.clone(),
            revision: session.binding.revision,
            backend_root: backend.artifact.root.clone(),
            tool_names: backend.tool_names.clone(),
            entry_path: backend.entry_path.clone(),
            method: method.id.clone(),
            input: input.input,
            capabilities: available,
            timeout_ms,
            max_output_bytes,
            cancelled,
            host_call: host,
            debug_trace: trace,
        };
        let result = self.executor.invoke(request).await;
        self.active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&input.request_id);
        let result = result?;
        validate_output(&method, &result)?;
        Ok(result)
    }

    fn backend_status(&self, backend: &ThMiniAppBackendPackage) -> ThMiniAppBackendStatus {
        let engine = self.executor.engine_capability();
        let runtime = &backend.manifest.runtime;
        let available = engine.available
            && engine.abi_versions.contains(&runtime.abi_version)
            && runtime.node.as_ref().is_some_and(|node| {
                self.executor
                    .supports(&node.version_range, runtime.abi_version)
            });
        let capabilities = self
            .all_capabilities()
            .into_iter()
            .map(|capability| ThMiniAppCapabilityStatus {
                capability,
                available: self
                    .host_capability_available(capability, self.workspace_root.as_deref()),
            })
            .collect::<Vec<_>>();
        ThMiniAppBackendStatus {
            available,
            methods: if available {
                backend
                    .manifest
                    .methods
                    .iter()
                    .map(ThMiniAppBackendMethod::catalog_descriptor)
                    .collect()
            } else {
                Vec::new()
            },
            capabilities,
        }
    }

    fn available_capabilities(&self, workspace_root: Option<&Path>) -> Vec<ThMiniAppCapability> {
        self.all_capabilities()
            .into_iter()
            .filter(|capability| self.host_capability_available(*capability, workspace_root))
            .collect()
    }

    fn all_capabilities(&self) -> Vec<ThMiniAppCapability> {
        vec![
            ThMiniAppCapability::Storage,
            ThMiniAppCapability::WorkspaceRead,
            ThMiniAppCapability::WorkspaceWrite,
            ThMiniAppCapability::HttpFetch,
            ThMiniAppCapability::Ai,
        ]
    }

    fn host_capability_available(
        &self,
        capability: ThMiniAppCapability,
        workspace_root: Option<&Path>,
    ) -> bool {
        match capability {
            ThMiniAppCapability::Storage | ThMiniAppCapability::Ai => true,
            ThMiniAppCapability::HttpFetch => false,
            ThMiniAppCapability::WorkspaceRead | ThMiniAppCapability::WorkspaceWrite => {
                workspace_root.is_some()
            }
        }
    }

    async fn handle_host_call(
        &self,
        session: &StoredBridgeSession,
        allowed: &[ThMiniAppCapability],
        operations: Option<&[String]>,
        trace: Option<&ThMiniAppDebugTraceCollector>,
        call: Value,
    ) -> Result<Value, ThMiniAppError> {
        let operation = call
            .get("operation")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                th_mini_app_error(
                    ThMiniAppErrorCode::CapabilityDenied,
                    "Host operation is missing.",
                )
            })?;
        let declared = call
            .get("capability")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                th_mini_app_error(
                    ThMiniAppErrorCode::CapabilityDenied,
                    "Host capability is missing.",
                )
            })?;
        let input = call.get("input").cloned().unwrap_or(Value::Null);
        let permission = backend_permission(operation)?;
        let required = required_capability(operation, permission, &input)?;
        if declared != required.as_str() {
            if let Some(trace) = trace {
                trace.record_host_call(declared, operation, ThMiniAppDebugHostCallOutcome::Denied);
            }
            return Err(th_mini_app_error(
                ThMiniAppErrorCode::CapabilityDenied,
                "The host call capability does not match its operation.",
            ));
        }
        if operations.is_some_and(|names| !names.iter().any(|name| name == permission)) {
            if let Some(trace) = trace {
                trace.record_host_call(declared, operation, ThMiniAppDebugHostCallOutcome::Denied);
            }
            return Err(th_mini_app_error(
                ThMiniAppErrorCode::CapabilityDenied,
                format!("Permission {permission} is not declared for this method."),
            ));
        }
        if let HostCapability::Grant(grant) = required {
            if !allowed.contains(&grant) {
                if let Some(trace) = trace {
                    trace.record_host_call(
                        declared,
                        operation,
                        ThMiniAppDebugHostCallOutcome::Denied,
                    );
                }
                return Err(th_mini_app_error(
                    ThMiniAppErrorCode::CapabilityDenied,
                    format!(
                        "Capability {} is not granted to this method.",
                        grant.as_str()
                    ),
                ));
            }
        }
        if let Some(trace) = trace {
            trace.record_host_call(declared, operation, ThMiniAppDebugHostCallOutcome::Allowed);
        }
        let result = match operation {
            "fs.readFile" | "fs.writeFile" | "fs.readdir" | "fs.stat" | "fs.remove"
            | "fs.mkdir" | "fs.rename" => self.file_operation(session, operation, input),
            "storage.get" | "storage.set" | "storage.delete" | "storage.keys" => {
                self.storage_operation(session, operation, input)
            }
            "http.fetch" => Err(th_mini_app_error(
                ThMiniAppErrorCode::CapabilityDenied,
                "http.fetch is not available in this deployment.",
            )),
            "ai.sessions.list" => self.ai_list_sessions(session, input),
            "ai.sessions.read" => self.ai_read_session(session, input),
            "ai.sessions.turns.read" => self.ai_read_turn(session, input).await,
            "ai.sessions.create" => self.ai_create_session(session, input).await,
            _ => Err(th_mini_app_error(
                ThMiniAppErrorCode::CapabilityDenied,
                "The host operation is not supported.",
            )),
        };
        if result.is_err() {
            if let Some(trace) = trace {
                trace.record_host_call(declared, operation, ThMiniAppDebugHostCallOutcome::Failed);
            }
        }
        result
    }

    fn file_operation(
        &self,
        session: &StoredBridgeSession,
        operation: &str,
        input: Value,
    ) -> Result<Value, ThMiniAppError> {
        let view = if operation == "fs.rename" {
            let from = string_field(&input, "from")?;
            let to = string_field(&input, "to")?;
            let from_view = self.view_for_path(session, from)?;
            let to_view = self.view_for_path(session, to)?;
            if from_view.root != to_view.root {
                return Err(th_mini_app_error(
                    ThMiniAppErrorCode::CapabilityDenied,
                    "A rename cannot cross capability roots.",
                ));
            }
            if !from_view.writable {
                return Err(th_mini_app_error(
                    ThMiniAppErrorCode::CapabilityDenied,
                    "This capability root is read-only.",
                ));
            }
            let source = from_view.resolve_for_mutation(from, false)?;
            let destination = to_view.resolve_for_mutation(to, true)?;
            reject_symlink(&source)?;
            if destination.exists() {
                return Err(th_mini_app_error(
                    ThMiniAppErrorCode::CapabilityDenied,
                    "The destination already exists.",
                ));
            }
            fs::rename(&source, &destination).map_err(file_error)?;
            return Ok(json!({ "from": from, "to": to }));
        } else {
            let path = string_field(&input, "path")?;
            self.view_for_path(session, path)?
        };
        if matches!(operation, "fs.writeFile" | "fs.remove" | "fs.mkdir") && !view.writable {
            return Err(th_mini_app_error(
                ThMiniAppErrorCode::CapabilityDenied,
                "The App package view is read-only.",
            ));
        }
        let virtual_path = string_field(&input, "path")?;
        match operation {
            "fs.readFile" => {
                let encoding = input
                    .get("encoding")
                    .and_then(Value::as_str)
                    .unwrap_or("utf8");
                if !matches!(encoding, "utf8" | "base64") {
                    return Err(th_mini_app_error(
                        ThMiniAppErrorCode::InputInvalid,
                        "File encoding must be utf8 or base64.",
                    ));
                }
                let path = view.resolve(virtual_path, false)?;
                reject_symlink(&path)?;
                let metadata = fs::metadata(&path).map_err(file_error)?;
                if !metadata.is_file() {
                    return Err(th_mini_app_error(
                        ThMiniAppErrorCode::CapabilityDenied,
                        "Only regular files can be read.",
                    ));
                }
                if metadata.len() > TH_MINI_APP_MAX_READ_BYTES {
                    return Err(th_mini_app_error(
                        ThMiniAppErrorCode::LimitExceeded,
                        "The requested file exceeds the read limit.",
                    ));
                }
                let bytes = fs::read(&path).map_err(file_error)?;
                let content = if encoding == "base64" {
                    base64::engine::general_purpose::STANDARD.encode(&bytes)
                } else {
                    String::from_utf8(bytes.clone()).map_err(|_| {
                        th_mini_app_error(
                            ThMiniAppErrorCode::CapabilityDenied,
                            "The file is not valid UTF-8.",
                        )
                    })?
                };
                Ok(json!({
                    "path": virtual_path,
                    "encoding": encoding,
                    "content": content,
                    "sizeBytes": bytes.len(),
                }))
            }
            "fs.writeFile" => {
                let content = string_field(&input, "content")?;
                let encoding = input
                    .get("encoding")
                    .and_then(Value::as_str)
                    .unwrap_or("utf8");
                let bytes = if encoding == "base64" {
                    base64::engine::general_purpose::STANDARD
                        .decode(content)
                        .map_err(|_| {
                            th_mini_app_error(
                                ThMiniAppErrorCode::InputInvalid,
                                "The file content is not valid base64.",
                            )
                        })?
                } else if encoding == "utf8" {
                    content.as_bytes().to_vec()
                } else {
                    return Err(th_mini_app_error(
                        ThMiniAppErrorCode::InputInvalid,
                        "File encoding must be utf8 or base64.",
                    ));
                };
                if bytes.len() as u64 > TH_MINI_APP_MAX_WRITE_BYTES {
                    return Err(th_mini_app_error(
                        ThMiniAppErrorCode::LimitExceeded,
                        "The requested write exceeds the file limit.",
                    ));
                }
                let path = view.resolve_for_mutation(virtual_path, true)?;
                if path.exists() {
                    reject_symlink(&path)?;
                    if !fs::metadata(&path).map_err(file_error)?.is_file() {
                        return Err(th_mini_app_error(
                            ThMiniAppErrorCode::CapabilityDenied,
                            "Only regular files can be written.",
                        ));
                    }
                }
                let parent = path.parent().ok_or_else(|| {
                    th_mini_app_error(
                        ThMiniAppErrorCode::CapabilityDenied,
                        "The file has no writable parent.",
                    )
                })?;
                let parent = parent.canonicalize().map_err(file_error)?;
                if !parent.starts_with(&view.root) {
                    return Err(th_mini_app_error(
                        ThMiniAppErrorCode::CapabilityDenied,
                        "The requested write escapes its capability root.",
                    ));
                }
                let temporary = parent.join(format!(".th-mini-app-{}.tmp", uuid::Uuid::new_v4()));
                let result = (|| -> Result<(), std::io::Error> {
                    fs::write(&temporary, &bytes)?;
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        fs::set_permissions(&temporary, fs::Permissions::from_mode(0o600))?;
                    }
                    fs::rename(&temporary, &path)
                })();
                let _ = fs::remove_file(&temporary);
                result.map_err(file_error)?;
                Ok(json!({ "path": virtual_path, "sizeBytes": bytes.len() }))
            }
            "fs.readdir" => view.readdir(virtual_path),
            "fs.stat" => {
                let path = view.resolve(virtual_path, false)?;
                reject_symlink(&path)?;
                let metadata = fs::metadata(&path).map_err(file_error)?;
                if !metadata.is_file() && !metadata.is_dir() {
                    return Err(th_mini_app_error(
                        ThMiniAppErrorCode::CapabilityDenied,
                        "The requested path has an unsupported type.",
                    ));
                }
                Ok(json!({
                    "path": virtual_path,
                    "type": if metadata.is_dir() { "directory" } else { "file" },
                    "sizeBytes": if metadata.is_file() { metadata.len() } else { 0 },
                }))
            }
            "fs.remove" => {
                view.remove(virtual_path)?;
                Ok(json!({ "removed": true }))
            }
            "fs.mkdir" => {
                let recursive = input
                    .get("recursive")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let path = view.resolve_for_mutation(virtual_path, true)?;
                if path.exists() {
                    reject_symlink(&path)?;
                    if !fs::metadata(&path).map_err(file_error)?.is_dir() {
                        return Err(th_mini_app_error(
                            ThMiniAppErrorCode::CapabilityDenied,
                            "The requested path is not a directory.",
                        ));
                    }
                    return Ok(json!({ "created": false }));
                }
                if recursive {
                    fs::create_dir_all(&path).map_err(file_error)?;
                } else {
                    fs::create_dir(&path).map_err(file_error)?;
                }
                Ok(json!({ "created": true }))
            }
            _ => Err(th_mini_app_error(
                ThMiniAppErrorCode::CapabilityDenied,
                "The host operation is not supported.",
            )),
        }
    }

    fn view_for_path(
        &self,
        session: &StoredBridgeSession,
        path: &str,
    ) -> Result<VirtualView, ThMiniAppError> {
        let Some(backend) = session.backend.as_ref() else {
            return Err(th_mini_app_error(
                ThMiniAppErrorCode::CapabilityDenied,
                "The App package is unavailable.",
            ));
        };
        if path == "/app" || path.starts_with("/app/") {
            return Ok(VirtualView {
                virtual_root: "/app".to_string(),
                root: backend.artifact.root.clone(),
                writable: false,
                follow_symbolic_links: false,
            });
        }
        if path == "/data" || path.starts_with("/data/") {
            return Ok(VirtualView {
                virtual_root: "/data".to_string(),
                root: session.app_data_root.clone(),
                writable: true,
                follow_symbolic_links: false,
            });
        }
        if path == "/workspace" || path.starts_with("/workspace/") {
            let Some(root) = session.workspace_root.clone() else {
                return Err(th_mini_app_error(
                    ThMiniAppErrorCode::CapabilityDenied,
                    "No workspace is authorized for this App.",
                ));
            };
            return Ok(VirtualView {
                virtual_root: "/workspace".to_string(),
                root,
                writable: true,
                follow_symbolic_links: false,
            });
        }
        if path == "/instance" || path.starts_with("/instance/") {
            return Ok(VirtualView {
                virtual_root: "/instance".to_string(),
                root: instance_file_access_root(),
                writable: true,
                follow_symbolic_links: true,
            });
        }
        Err(th_mini_app_error(
            ThMiniAppErrorCode::CapabilityDenied,
            "The requested path is outside the capability roots.",
        ))
    }

    fn storage_operation(
        &self,
        session: &StoredBridgeSession,
        operation: &str,
        input: Value,
    ) -> Result<Value, ThMiniAppError> {
        let _guard = self
            .storage_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let file = &session.storage_file;
        let mut storage = read_storage(file)?;
        match operation {
            "storage.get" => {
                let key = storage_key(&input)?;
                Ok(storage.get(key).cloned().unwrap_or(Value::Null))
            }
            "storage.set" => {
                let key = storage_key(&input)?.to_string();
                let value = input.get("value").cloned().unwrap_or(Value::Null);
                let bytes = serde_json::to_vec(&value).map_err(|cause| {
                    th_mini_app_error(ThMiniAppErrorCode::InputInvalid, cause.to_string())
                })?;
                if bytes.len() > 1024 * 1024 {
                    return Err(th_mini_app_error(
                        ThMiniAppErrorCode::LimitExceeded,
                        "The storage value exceeds the size limit.",
                    ));
                }
                storage.insert(key, value);
                if storage.len() > 10_000 {
                    return Err(th_mini_app_error(
                        ThMiniAppErrorCode::LimitExceeded,
                        "The storage entry limit was exceeded.",
                    ));
                }
                write_storage(file, &storage)?;
                Ok(json!({ "stored": true }))
            }
            "storage.delete" => {
                let key = storage_key(&input)?;
                let deleted = storage.remove(key).is_some();
                write_storage(file, &storage)?;
                Ok(json!({ "deleted": deleted }))
            }
            "storage.keys" => {
                let mut keys = storage.keys().cloned().collect::<Vec<_>>();
                keys.sort();
                Ok(json!(keys))
            }
            _ => Err(th_mini_app_error(
                ThMiniAppErrorCode::CapabilityDenied,
                "The storage operation is not supported.",
            )),
        }
    }

    fn ai_list_sessions(
        &self,
        session: &StoredBridgeSession,
        input: Value,
    ) -> Result<Value, ThMiniAppError> {
        let page = input
            .get("page")
            .and_then(Value::as_u64)
            .unwrap_or(1)
            .clamp(1, 500);
        let page_size = input
            .get("pageSize")
            .and_then(Value::as_u64)
            .unwrap_or(20)
            .clamp(1, 100);
        let mut candidates = self.authorized_ai_sessions(session);
        candidates.sort_by(|left, right| {
            right
                .updated_at
                .cmp(&left.updated_at)
                .then_with(|| left.id.cmp(&right.id))
        });
        let total = candidates.len() as u64;
        let offset = page.saturating_sub(1).saturating_mul(page_size) as usize;
        Ok(json!({
            "sessions": candidates.into_iter().skip(offset).take(page_size as usize).map(|session| session_summary(&session)).collect::<Vec<_>>(),
            "pagination": pagination(total, page, page_size),
        }))
    }

    fn ai_read_session(
        &self,
        session: &StoredBridgeSession,
        input: Value,
    ) -> Result<Value, ThMiniAppError> {
        let target = self.require_ai_session(session, string_field(&input, "sessionId")?)?;
        let cwd = target
            .cwd
            .as_deref()
            .and_then(|cwd| fs::canonicalize(cwd).ok())
            .and_then(|cwd| {
                session.workspace_root.as_ref().and_then(|workspace| {
                    cwd.strip_prefix(workspace).ok().map(|relative| {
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
                })
            });
        let model_name = target
            .model_selection
            .as_ref()
            .and_then(|selection| selection.get("modelName"))
            .and_then(Value::as_str)
            .map(ToString::to_string);
        let mut value = json!({
            "session": session_summary(&target),
            "turns": target.conversation_turns().into_iter().filter_map(|turn| turn_summary(turn.clone())).take(50).collect::<Vec<_>>(),
        });
        if let Some(cwd) = cwd {
            value["cwd"] = json!(cwd);
        }
        if let Some(model_name) = model_name {
            value["modelName"] = json!(model_name);
        }
        if let Some(reasoning_effort) = target.reasoning_effort {
            value["reasoningEffort"] = json!(reasoning_effort);
        }
        Ok(value)
    }

    async fn ai_read_turn(
        &self,
        session: &StoredBridgeSession,
        input: Value,
    ) -> Result<Value, ThMiniAppError> {
        let target = self.require_ai_session(session, string_field(&input, "sessionId")?)?;
        let requested_turn = string_field(&input, "turnId")?;
        let turn = target
            .conversation_turns()
            .into_iter()
            .find(|turn| {
                turn.get("id").and_then(Value::as_str) == Some(requested_turn)
                    || turn.get("providerTurnId").and_then(Value::as_str) == Some(requested_turn)
            })
            .ok_or_else(|| {
                th_mini_app_error(
                    ThMiniAppErrorCode::ProviderFailed,
                    "AI Session turn was not found.",
                )
            })?;
        let turn_id = turn
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or(requested_turn)
            .to_string();
        let timeline = self
            .ai_session_controller
            .turn_timeline(&target.id, &turn_id)
            .await
            .map_err(|cause| {
                th_mini_app_error(ThMiniAppErrorCode::ProviderFailed, cause.to_string())
            })?;
        let page = input
            .get("page")
            .and_then(Value::as_u64)
            .unwrap_or(1)
            .clamp(1, 500);
        let page_size = input
            .get("pageSize")
            .and_then(Value::as_u64)
            .unwrap_or(50)
            .clamp(1, 100);
        let total = timeline.items.len() as u64;
        let offset = page.saturating_sub(1).saturating_mul(page_size) as usize;
        Ok(json!({
            "sessionId": target.id,
            "turnId": turn_id,
            "items": timeline.items.into_iter().skip(offset).take(page_size as usize).map(|item| project_timeline_item(&target.id, &turn_id, item)).collect::<Vec<_>>(),
            "pagination": pagination(total, page, page_size),
        }))
    }

    async fn ai_create_session(
        &self,
        session: &StoredBridgeSession,
        input: Value,
    ) -> Result<Value, ThMiniAppError> {
        let client_request_id = string_field(&input, "clientRequestId")?.to_string();
        let message = string_field(&input, "message")?.to_string();
        if message.chars().count() > 20_000 {
            return Err(th_mini_app_error(
                ThMiniAppErrorCode::InputInvalid,
                "The AI Session message is too long.",
            ));
        }
        let workspace = session.workspace_root.as_ref().ok_or_else(|| {
            th_mini_app_error(
                ThMiniAppErrorCode::CapabilityUnavailable,
                "AI Session creation requires an authorized workspace.",
            )
        })?;
        let result = self
            .ai_session_controller
            .create_session(AiSessionCreateInput {
                agent: "codex".to_string(),
                cwd: AiSessionRuntimePathInput {
                    runtime_path_type: "runtime-path".to_string(),
                    path: workspace.display().to_string(),
                },
                cwd_folder_id: None,
                git_selection: None,
                workspace_selection: None,
                model_selection: None,
                reasoning_effort: None,
                story_id: session.session.story_id.clone(),
                message: AiSessionMessageInput {
                    message,
                    mode: None,
                    client_request_id: Some(client_request_id),
                    attachments: Vec::new(),
                    references: Vec::new(),
                    mentions: Vec::new(),
                    permission_mode: Some(AiSessionPermissionMode::Ask),
                },
            })
            .await
            .map_err(|cause| {
                th_mini_app_error(ThMiniAppErrorCode::ProviderFailed, cause.to_string())
            })?;
        Ok(json!({
            "disposition": if result.disposition == "already-created" { "already-created" } else { "created" },
            "aiSessionId": result.ai_session_id,
        }))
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
                session
                    .session
                    .story_id
                    .as_ref()
                    .is_none_or(|story_id| candidate.story_id.as_ref() == Some(story_id))
            })
            .collect()
    }

    fn require_ai_session(
        &self,
        session: &StoredBridgeSession,
        session_id: &str,
    ) -> Result<AiSession, ThMiniAppError> {
        let target = self.ai_sessions.get(session_id).ok_or_else(|| {
            th_mini_app_error(
                ThMiniAppErrorCode::ProviderFailed,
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
            return Err(th_mini_app_error(
                ThMiniAppErrorCode::CapabilityDenied,
                "AI Session is not exposed through this App.",
            ));
        }
        Ok(target)
    }

    fn app_data_root(&self, app_id: &str) -> Result<PathBuf, ThMiniAppBridgeError> {
        let name = hex::encode(Sha256::digest(app_id.as_bytes()));
        let root = self.data_root.join("apps").join(name);
        fs::create_dir_all(&root).map_err(|cause| {
            ThMiniAppBridgeError::new(
                ThMiniAppBridgeErrorCode::BridgeExecutionFailed,
                cause.to_string(),
            )
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&root, fs::Permissions::from_mode(0o700));
        }
        fs::canonicalize(&root).map_err(|cause| {
            ThMiniAppBridgeError::new(
                ThMiniAppBridgeErrorCode::BridgeExecutionFailed,
                cause.to_string(),
            )
        })
    }

    fn app_storage_file(&self, app_id: &str) -> Result<PathBuf, ThMiniAppBridgeError> {
        th_mini_app_storage_file(&self.storage_root, app_id)
    }

    fn require_enabled(&self) -> Result<(), ThMiniAppBridgeError> {
        if self.enabled {
            Ok(())
        } else {
            Err(ThMiniAppBridgeError::new(
                ThMiniAppBridgeErrorCode::BridgeFeatureDisabled,
                "TH Apps are disabled for this TaskHandoff deployment.",
            ))
        }
    }

    fn require_optional(
        &self,
        session_id: &str,
    ) -> Result<Option<StoredBridgeSession>, ThMiniAppBridgeError> {
        let mut sessions = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        sessions.retain(|_, session| session.expires_at > Utc::now());
        Ok(sessions.get(session_id).cloned())
    }

    fn require_session(
        &self,
        binding: &ThMiniAppBridgeBinding,
        capability: impl FnOnce(&ThMiniAppBridgeCapabilities) -> bool,
    ) -> Result<StoredBridgeSession, ThMiniAppBridgeError> {
        let mut sessions = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        sessions.retain(|_, session| session.expires_at > Utc::now());
        let session = sessions.get(&binding.session_id).cloned().ok_or_else(|| {
            ThMiniAppBridgeError::new(
                ThMiniAppBridgeErrorCode::BridgeSessionNotFound,
                "Bridge session was not found.",
            )
        })?;
        assert_same_binding(&session, binding)?;
        if !capability(&session.session.bridge) {
            return Err(ThMiniAppBridgeError::new(
                ThMiniAppBridgeErrorCode::BridgeCapabilityDenied,
                "Bridge capability is not granted.",
            ));
        }
        Ok(session)
    }
}

fn th_mini_app_storage_file(
    storage_root: &Path,
    app_id: &str,
) -> Result<PathBuf, ThMiniAppBridgeError> {
    let name = hex::encode(Sha256::digest(app_id.as_bytes()));
    fs::create_dir_all(storage_root).map_err(|cause| {
        ThMiniAppBridgeError::new(
            ThMiniAppBridgeErrorCode::BridgeExecutionFailed,
            cause.to_string(),
        )
    })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(storage_root, fs::Permissions::from_mode(0o700));
    }
    let root = fs::canonicalize(storage_root).map_err(|cause| {
        ThMiniAppBridgeError::new(
            ThMiniAppBridgeErrorCode::BridgeExecutionFailed,
            cause.to_string(),
        )
    })?;
    Ok(root.join(format!("{name}.json")))
}

#[derive(Clone)]
struct VirtualView {
    virtual_root: String,
    root: PathBuf,
    writable: bool,
    follow_symbolic_links: bool,
}

impl VirtualView {
    fn resolve(&self, input: &str, allow_missing: bool) -> Result<PathBuf, ThMiniAppError> {
        self.resolve_with_options(input, allow_missing, true)
    }

    /// Mutations must not be redirected through a final symlink. Intermediate
    /// symlinks may be followed for the instance view, but the leaf itself is
    /// always rejected so remove/rename/write cannot unexpectedly target the
    /// linked object. This mirrors the Node runtime file view.
    fn resolve_for_mutation(
        &self,
        input: &str,
        allow_missing: bool,
    ) -> Result<PathBuf, ThMiniAppError> {
        self.resolve_with_options(input, allow_missing, false)
    }

    fn remove(&self, input: &str) -> Result<(), ThMiniAppError> {
        if !self.writable {
            return Err(th_mini_app_error(
                ThMiniAppErrorCode::CapabilityDenied,
                "This capability root is read-only.",
            ));
        }
        let path = self.resolve_for_mutation(input, false)?;
        let metadata = fs::symlink_metadata(&path).map_err(file_error)?;
        if metadata.file_type().is_symlink() {
            return Err(th_mini_app_error(
                ThMiniAppErrorCode::CapabilityDenied,
                "Symbolic links are not available in a th-mini-app view.",
            ));
        }
        if metadata.is_dir() {
            if fs::read_dir(&path).map_err(file_error)?.next().is_some() {
                return Err(th_mini_app_error(
                    ThMiniAppErrorCode::CapabilityDenied,
                    "Non-empty directories cannot be removed.",
                ));
            }
            fs::remove_dir(&path).map_err(file_error)?;
        } else if metadata.is_file() {
            fs::remove_file(&path).map_err(file_error)?;
        } else {
            return Err(th_mini_app_error(
                ThMiniAppErrorCode::CapabilityDenied,
                "The requested path has an unsupported type.",
            ));
        }
        Ok(())
    }

    fn readdir(&self, input: &str) -> Result<Value, ThMiniAppError> {
        let path = self.resolve(input, false)?;
        reject_symlink(&path)?;
        if !fs::metadata(&path).map_err(file_error)?.is_dir() {
            return Err(th_mini_app_error(
                ThMiniAppErrorCode::CapabilityDenied,
                "The requested path is not a directory.",
            ));
        }
        let mut entries = fs::read_dir(&path)
            .map_err(file_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(file_error)?;
        if entries.len() > TH_MINI_APP_MAX_DIRECTORY_ENTRIES {
            return Err(th_mini_app_error(
                ThMiniAppErrorCode::LimitExceeded,
                "The directory exceeds the entry limit.",
            ));
        }
        entries.sort_by_key(|entry| entry.file_name());
        let mut result = Vec::new();
        for entry in entries {
            let entry_path = entry.path();
            let mut metadata = fs::symlink_metadata(&entry_path).map_err(file_error)?;
            if metadata.file_type().is_symlink() {
                if !self.follow_symbolic_links {
                    return Err(th_mini_app_error(
                        ThMiniAppErrorCode::CapabilityDenied,
                        "The directory contains an unsupported file type.",
                    ));
                }
                let target = entry_path.canonicalize().map_err(file_error)?;
                if !target.starts_with(&self.root) {
                    return Err(th_mini_app_error(
                        ThMiniAppErrorCode::CapabilityDenied,
                        "The requested path escapes its capability root.",
                    ));
                }
                metadata = fs::metadata(&target).map_err(file_error)?;
            }
            if !metadata.is_file() && !metadata.is_dir() {
                return Err(th_mini_app_error(
                    ThMiniAppErrorCode::CapabilityDenied,
                    "The directory contains an unsupported file type.",
                ));
            }
            result.push(json!({
                "name": entry.file_name().to_string_lossy(),
                "type": if metadata.is_dir() { "directory" } else { "file" },
                "sizeBytes": if metadata.is_file() { metadata.len() } else { 0 },
            }));
        }
        Ok(Value::Array(result))
    }

    fn resolve_with_options(
        &self,
        input: &str,
        allow_missing: bool,
        follow_final_symbolic_link: bool,
    ) -> Result<PathBuf, ThMiniAppError> {
        if input.is_empty()
            || input.len() > 4_096
            || input.contains('\\')
            || input.contains('\0')
            || input.contains("//")
            || input
                .split('/')
                .any(|segment| segment == "." || segment == "..")
        {
            return Err(th_mini_app_error(
                ThMiniAppErrorCode::CapabilityDenied,
                "The requested path is not a valid virtual path.",
            ));
        }
        let relative = if input == self.virtual_root {
            ""
        } else {
            input
                .strip_prefix(&format!("{}/", self.virtual_root))
                .ok_or_else(|| {
                    th_mini_app_error(
                        ThMiniAppErrorCode::CapabilityDenied,
                        "The requested path escapes its capability root.",
                    )
                })?
        };
        let segments = relative
            .split('/')
            .filter(|segment| !segment.is_empty())
            .collect::<Vec<_>>();
        let mut current = self.root.clone();
        for (index, segment) in segments.iter().enumerate() {
            current.push(segment);
            match fs::symlink_metadata(&current) {
                Ok(metadata)
                    if metadata.file_type().is_symlink()
                        && (!self.follow_symbolic_links
                            || (index + 1 == segments.len() && !follow_final_symbolic_link)) =>
                {
                    return Err(th_mini_app_error(
                        ThMiniAppErrorCode::CapabilityDenied,
                        "Symbolic links are not available in a th-mini-app view.",
                    ));
                }
                Ok(_) => {}
                Err(cause) if allow_missing && cause.kind() == std::io::ErrorKind::NotFound => {
                    break
                }
                Err(cause) => return Err(file_error(cause)),
            }
        }
        if current.exists() {
            let canonical = current.canonicalize().map_err(file_error)?;
            if !canonical.starts_with(&self.root) {
                return Err(th_mini_app_error(
                    ThMiniAppErrorCode::CapabilityDenied,
                    "The requested path escapes its capability root.",
                ));
            }
            return Ok(canonical);
        }
        let parent = current.parent().ok_or_else(|| {
            th_mini_app_error(
                ThMiniAppErrorCode::CapabilityDenied,
                "The requested path has no parent.",
            )
        })?;
        let parent = parent.canonicalize().map_err(file_error)?;
        if !parent.starts_with(&self.root) {
            return Err(th_mini_app_error(
                ThMiniAppErrorCode::CapabilityDenied,
                "The requested path escapes its capability root.",
            ));
        }
        Ok(current)
    }
}

enum HostCapability {
    App,
    Grant(ThMiniAppCapability),
}

impl HostCapability {
    fn as_str(&self) -> &'static str {
        match self {
            Self::App => "app",
            Self::Grant(capability) => capability.as_str(),
        }
    }
}

fn backend_permission(operation: &str) -> Result<&'static str, ThMiniAppError> {
    match operation {
        "storage.get" | "storage.set" | "storage.delete" | "storage.keys" => Ok("storage"),
        "fs.readFile" | "fs.readdir" | "fs.stat" => Ok("fs.read"),
        "fs.writeFile" | "fs.remove" | "fs.mkdir" | "fs.rename" => Ok("fs.write"),
        "ai.sessions.list" | "ai.sessions.read" | "ai.sessions.turns.read" => Ok("ai.read"),
        "ai.sessions.create" => Ok("ai.write"),
        "http.fetch" => Ok("http"),
        _ => Err(th_mini_app_error(
            ThMiniAppErrorCode::CapabilityDenied,
            "The host operation is not supported.",
        )),
    }
}

fn required_capability(
    operation: &str,
    permission: &str,
    input: &Value,
) -> Result<HostCapability, ThMiniAppError> {
    if permission == "storage" {
        return Ok(HostCapability::Grant(ThMiniAppCapability::Storage));
    }
    if permission == "http" {
        return Ok(HostCapability::Grant(ThMiniAppCapability::HttpFetch));
    }
    if matches!(permission, "ai.read" | "ai.write") {
        return Ok(HostCapability::Grant(ThMiniAppCapability::Ai));
    }
    let paths = if operation == "fs.rename" {
        vec![string_field(input, "from")?, string_field(input, "to")?]
    } else {
        vec![string_field(input, "path")?]
    };
    let roots = paths
        .into_iter()
        .map(|path| {
            if path == "/app" || path.starts_with("/app/") {
                Ok("app")
            } else if path == "/workspace" || path.starts_with("/workspace/") {
                Ok("workspace")
            } else if path == "/instance" || path.starts_with("/instance/") {
                Ok("workspace")
            } else if path == "/data" || path.starts_with("/data/") {
                Ok("data")
            } else {
                Err(th_mini_app_error(
                    ThMiniAppErrorCode::CapabilityDenied,
                    "The requested path is outside the capability roots.",
                ))
            }
        })
        .collect::<Result<Vec<_>, _>>()?;
    if roots.windows(2).any(|pair| pair[0] != pair[1]) {
        return Err(th_mini_app_error(
            ThMiniAppErrorCode::CapabilityDenied,
            "A file operation cannot cross capability roots.",
        ));
    }
    let write = permission == "fs.write";
    match roots.first().copied() {
        Some("app") if write => Err(th_mini_app_error(
            ThMiniAppErrorCode::CapabilityDenied,
            "The App package view is read-only.",
        )),
        Some("app") => Ok(HostCapability::App),
        Some("data") => Ok(HostCapability::Grant(ThMiniAppCapability::Storage)),
        Some("workspace") => Ok(HostCapability::Grant(if write {
            ThMiniAppCapability::WorkspaceWrite
        } else {
            ThMiniAppCapability::WorkspaceRead
        })),
        _ => Err(th_mini_app_error(
            ThMiniAppErrorCode::CapabilityDenied,
            "The requested path is outside the capability roots.",
        )),
    }
}

fn instance_file_access_root() -> PathBuf {
    let workspace = instance_workspace_root();
    if file_access_scope_mode()
        == controlled_instance_workspace::FileAccessScopeMode::InstanceDirectory
    {
        return controlled_instance_workspace::real_path_or_self(workspace);
    }
    workspace
        .ancestors()
        .last()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("/"))
}

fn same_binding(left: &ThMiniAppBridgeBinding, right: &ThMiniAppBridgeBinding) -> bool {
    left.session_id == right.session_id
        && left.actor_ref == right.actor_ref
        && left.app_id == right.app_id
        && left.view_id == right.view_id
        && left.revision == right.revision
        && left.manifest_digest == right.manifest_digest
        && left.frontend_digest == right.frontend_digest
        && left.backend_digest == right.backend_digest
        && left.story_id == right.story_id
}

fn same_close_binding(left: &ThMiniAppBridgeBinding, right: &ThMiniAppBridgeBinding) -> bool {
    left.actor_ref == right.actor_ref
        && left.app_id == right.app_id
        && left.view_id == right.view_id
        && left.revision == right.revision
        && left.manifest_digest == right.manifest_digest
        && left.frontend_digest == right.frontend_digest
        && left.story_id == right.story_id
}

fn assert_same_binding(
    session: &StoredBridgeSession,
    binding: &ThMiniAppBridgeBinding,
) -> Result<(), ThMiniAppBridgeError> {
    if session.binding.actor_ref != binding.actor_ref {
        return Err(ThMiniAppBridgeError::new(
            ThMiniAppBridgeErrorCode::BridgeCapabilityDenied,
            "Bridge session belongs to another operator.",
        ));
    }
    if !same_binding(&session.binding, binding) {
        return Err(ThMiniAppBridgeError::new(
            ThMiniAppBridgeErrorCode::BridgeRevisionMismatch,
            "Bridge request does not match the bound App revision.",
        ));
    }
    Ok(())
}

fn unavailable_backend_status() -> ThMiniAppBackendStatus {
    ThMiniAppBackendStatus {
        available: false,
        methods: Vec::new(),
        capabilities: vec![
            ThMiniAppCapability::Storage,
            ThMiniAppCapability::WorkspaceRead,
            ThMiniAppCapability::WorkspaceWrite,
            ThMiniAppCapability::HttpFetch,
            ThMiniAppCapability::Ai,
        ]
        .into_iter()
        .map(|capability| ThMiniAppCapabilityStatus {
            capability,
            available: false,
        })
        .collect(),
    }
}

fn validate_schema(schema: &Map<String, Value>, value: &Value) -> Result<(), String> {
    let validator = jsonschema::validator_for(&Value::Object(schema.clone()))
        .map_err(|cause| cause.to_string())?;
    validator.validate(value).map_err(|cause| cause.to_string())
}

fn validate_output(
    method: &ThMiniAppMethodDescriptor,
    value: &Value,
) -> Result<(), ThMiniAppError> {
    let serialized = serde_json::to_vec(value)
        .map_err(|cause| th_mini_app_error(ThMiniAppErrorCode::OutputInvalid, cause.to_string()))?;
    if serialized.len() as u64 > method.max_output_bytes {
        return Err(th_mini_app_error(
            ThMiniAppErrorCode::LimitExceeded,
            "The method result exceeds the output limit.",
        ));
    }
    validate_schema(&method.output_schema, value).map_err(|cause| {
        th_mini_app_error(
            ThMiniAppErrorCode::OutputInvalid,
            format!("The method result does not match its schema: {cause}"),
        )
    })
}

fn string_field<'a>(input: &'a Value, field: &str) -> Result<&'a str, ThMiniAppError> {
    input
        .get(field)
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| {
            th_mini_app_error(
                ThMiniAppErrorCode::InputInvalid,
                format!("{field} must be a non-empty string."),
            )
        })
}

fn storage_key(input: &Value) -> Result<&str, ThMiniAppError> {
    let key = string_field(input, "key")?;
    if key.len() > 240
        || !key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._:-".contains(&byte))
    {
        return Err(th_mini_app_error(
            ThMiniAppErrorCode::InputInvalid,
            "The storage key is invalid.",
        ));
    }
    Ok(key)
}

fn read_storage(path: &Path) -> Result<Map<String, Value>, ThMiniAppError> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice::<Map<String, Value>>(&bytes).map_err(|cause| {
            th_mini_app_error(ThMiniAppErrorCode::ProviderFailed, cause.to_string())
        }),
        Err(cause) if cause.kind() == std::io::ErrorKind::NotFound => Ok(Map::new()),
        Err(cause) => Err(file_error(cause)),
    }
}

fn write_storage(path: &Path, value: &Map<String, Value>) -> Result<(), ThMiniAppError> {
    let bytes = serde_json::to_vec(value).map_err(|cause| {
        th_mini_app_error(ThMiniAppErrorCode::ProviderFailed, cause.to_string())
    })?;
    let temporary = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    fs::write(&temporary, bytes).map_err(file_error)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&temporary, fs::Permissions::from_mode(0o600)).map_err(file_error)?;
    }
    fs::rename(&temporary, path).map_err(|cause| {
        let _ = fs::remove_file(&temporary);
        file_error(cause)
    })
}

fn reject_symlink(path: &Path) -> Result<(), ThMiniAppError> {
    let metadata = fs::symlink_metadata(path).map_err(file_error)?;
    if metadata.file_type().is_symlink() {
        return Err(th_mini_app_error(
            ThMiniAppErrorCode::CapabilityDenied,
            "Symbolic links are not available in a th-mini-app view.",
        ));
    }
    Ok(())
}

fn file_error(cause: std::io::Error) -> ThMiniAppError {
    if cause.kind() == std::io::ErrorKind::NotFound {
        th_mini_app_error(
            ThMiniAppErrorCode::ProviderFailed,
            "The requested file was not found.",
        )
    } else {
        th_mini_app_error(ThMiniAppErrorCode::ProviderFailed, cause.to_string())
    }
}

fn th_mini_app_error(code: ThMiniAppErrorCode, message: impl Into<String>) -> ThMiniAppError {
    ThMiniAppError::new(code, message)
}

fn pagination(total_items: u64, page: u64, page_size: u64) -> Value {
    json!({
        "page": page,
        "pageSize": page_size,
        "totalItems": total_items,
        "totalPages": if total_items == 0 { 0 } else { total_items.div_ceil(page_size) },
        "hasMore": page.saturating_mul(page_size) < total_items,
    })
}

fn session_summary(session: &AiSession) -> Value {
    let mut value = json!({
        "id": session.id,
        "agent": session.agent,
        "status": session.status,
        "updatedAt": session.updated_at,
    });
    if let Some(title) = session
        .title
        .as_ref()
        .filter(|title| !title.trim().is_empty())
    {
        value["title"] = json!(title);
    }
    if let Some(story_id) = session.story_id.as_ref() {
        value["storyId"] = json!(story_id);
    }
    value
}

fn turn_summary(turn: Value) -> Option<Value> {
    let started_at = turn
        .get("startedAt")
        .and_then(Value::as_str)
        .or_else(|| turn.get("updatedAt").and_then(Value::as_str))
        .or_else(|| turn.get("completedAt").and_then(Value::as_str))?;
    let mut value = json!({
        "id": turn.get("id")?.as_str()?,
        "status": turn.get("status").and_then(Value::as_str).unwrap_or("running"),
        "phase": turn.get("phase").and_then(Value::as_str).unwrap_or("unknown"),
        "startedAt": started_at,
        "updatedAt": turn.get("updatedAt").and_then(Value::as_str).unwrap_or(started_at),
    });
    if let Some(completed_at) = turn.get("completedAt").and_then(Value::as_str) {
        value["completedAt"] = json!(completed_at);
    }
    Some(value)
}

fn project_timeline_item(
    session_id: &str,
    turn_id: &str,
    item: controlled_instance_protocol::AiSessionTimelineItem,
) -> Value {
    let id = format!(
        "{session_id}:{turn_id}:{}",
        controlled_instance_protocol::AiSessionTimelineItem::id(&item)
    );
    match item {
        controlled_instance_protocol::AiSessionTimelineItem::UserMessage { text, .. } => json!({
            "id": id,
            "type": "user-message",
            "text": truncate_text(&text),
        }),
        controlled_instance_protocol::AiSessionTimelineItem::AiMessage { text, .. } => json!({
            "id": id,
            "type": "ai-message",
            "text": truncate_text(&text),
        }),
        controlled_instance_protocol::AiSessionTimelineItem::Activity {
            activity_kind,
            title,
            status,
            summary,
            input,
            output,
            ..
        } => {
            let mut value = json!({
                "id": id,
                "type": "activity",
                "activityKind": activity_kind,
                "title": title,
            });
            if let Some(status) = status {
                value["status"] = json!(match status {
                    controlled_instance_protocol::AiSessionTimelineActivityStatus::Running =>
                        "running",
                    controlled_instance_protocol::AiSessionTimelineActivityStatus::Completed =>
                        "completed",
                    controlled_instance_protocol::AiSessionTimelineActivityStatus::Failed =>
                        "failed",
                    controlled_instance_protocol::AiSessionTimelineActivityStatus::Waiting =>
                        "waiting",
                });
            }
            if let Some(summary) = summary {
                value["summary"] = json!(truncate_text(&summary));
            }
            if let Some(input) = input {
                value["input"] = json!(truncate_text(&input));
            }
            if let Some(output) = output {
                value["output"] = json!(truncate_text(&output));
            }
            value
        }
    }
}

fn truncate_text(value: &str) -> String {
    value.chars().take(TH_MINI_APP_MAX_TEXT_CHARS).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backend_calls_match_shared_permission_groups() {
        let matrix: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/th-mini-app-manifest-matrix.json"
        ))
        .unwrap();
        for (permission, calls) in matrix["permissionCalls"].as_object().unwrap() {
            for call in calls.as_array().unwrap() {
                assert_eq!(
                    backend_permission(call.as_str().unwrap()).unwrap(),
                    permission
                );
            }
        }
        assert!(backend_permission("storage.unknown").is_err());
    }

    #[test]
    fn th_mini_app_storage_file_lives_outside_the_app_data_view() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let data_root = temporary.path().join("data");
        let app_id = "th_mini_app_0000000000011";
        let app_data_root = data_root
            .join("apps")
            .join(hex::encode(Sha256::digest(app_id.as_bytes())));
        fs::create_dir_all(&app_data_root).expect("app data directory");

        let storage_root = temporary.path().join("storage");
        let storage_file = th_mini_app_storage_file(&storage_root, app_id).expect("storage path");

        assert!(storage_file.starts_with(storage_root.canonicalize().expect("storage root")));
        assert!(!storage_file.starts_with(&app_data_root));
    }

    #[cfg(unix)]
    #[test]
    fn instance_view_follows_symlinks_without_escaping_its_root() {
        use std::os::unix::fs::symlink;

        let root = tempfile::tempdir().expect("root");
        let inside = root.path().join("inside");
        let outside = tempfile::tempdir().expect("outside");
        fs::create_dir_all(&inside).expect("inside");
        fs::write(inside.join("note.txt"), "inside").expect("inside file");
        fs::write(outside.path().join("note.txt"), "outside").expect("outside file");
        symlink(&inside, root.path().join("shared")).expect("inside symlink");
        symlink(outside.path(), root.path().join("escape")).expect("escape symlink");
        let root = root.path().canonicalize().expect("canonical root");

        let instance = VirtualView {
            virtual_root: "/instance".to_string(),
            root: root.clone(),
            writable: true,
            follow_symbolic_links: true,
        };
        assert_eq!(
            instance
                .resolve("/instance/shared/note.txt", false)
                .expect("inside symlink"),
            inside
                .canonicalize()
                .expect("canonical inside")
                .join("note.txt")
        );
        assert!(instance
            .resolve("/instance/escape/note.txt", false)
            .is_err());
        assert!(instance
            .resolve_for_mutation("/instance/escape/new-dir", true)
            .is_err());
        assert_eq!(
            instance
                .resolve("/instance/shared", false)
                .expect("read follows inside symlink"),
            inside.canonicalize().expect("canonical inside directory")
        );
        let entries = instance
            .readdir("/instance/shared")
            .expect("readdir follows inside symlink");
        assert_eq!(entries.as_array().expect("directory entries").len(), 1);
        assert_eq!(
            instance
                .resolve_for_mutation("/instance/shared", false)
                .expect_err("mutation rejects final symlink")
                .code,
            ThMiniAppErrorCode::CapabilityDenied
        );
        assert_eq!(
            instance
                .remove("/instance/shared")
                .expect_err("remove rejects final symlink")
                .code,
            ThMiniAppErrorCode::CapabilityDenied
        );
        assert!(root.join("shared").symlink_metadata().is_ok());
        assert!(inside.join("note.txt").is_file());

        fs::write(root.join("remove-me.txt"), "remove").expect("removable file");
        instance
            .remove("/instance/remove-me.txt")
            .expect("regular file removal");
        assert!(!root.join("remove-me.txt").exists());

        let strict = VirtualView {
            virtual_root: "/instance".to_string(),
            root,
            writable: true,
            follow_symbolic_links: false,
        };
        assert!(strict.resolve("/instance/shared/note.txt", false).is_err());
        assert!(strict.readdir("/instance/shared").is_err());
    }
}

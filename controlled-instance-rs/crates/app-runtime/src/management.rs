use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use chrono::{SecondsFormat, Utc};
use controlled_instance_core::{
    atomic::{read_json, write_json_atomic},
    text::truncate_utf16_tail,
};
use controlled_instance_protocol::{
    mint_entity_id, AppManagementCommand, AppManagementError, AppManagementEvent, AppManagementJob,
    AppManagementJobState, AppManagementOperation, AppManagementOperationRequest,
    AppManagementSnapshot, FinalComputerCapabilities, ManagedAppActionReason,
    ManagedAppActionReasonCode, ManagedAppManagementSource, ManagedAppUpdateCheck,
    ManagedAppUpdateState,
};
use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::OnceCell;

use crate::{
    builtin_managed_app_definitions, detect_final_computer_capabilities,
    detect_final_computer_capabilities_sync, detect_managed_app_ownership_with_context,
    detect_managed_app_recipe_target,
    install_environment::{AppInstallEnvironmentManager, AppInstallExecutionPolicy},
    managed::detect_managed_app_with_managed_root_for_target_and_env,
    managed_app_projection,
    registry_native_package::{installed_selection, resolve_app_recipe, version_range},
    select_install_recipe, AppRecipeExecutionContext, AppRecipeExecutionError, AppRecipeExecutor,
    AppRecipeRunner, AppUpdateCheckResult, AppUpdateChecker, InstallRecipe, ManagedAppDefinition,
    ManagedAppDetectionResult, ManagedAppOwnershipContext,
};

const ACTIVE_STATES: [AppManagementJobState; 2] = [
    AppManagementJobState::Queued,
    AppManagementJobState::Running,
];
const JOB_LOG_LIMIT: usize = 32_768;
const JOB_PROGRESS_PERSIST_INTERVAL: Duration = Duration::from_millis(250);
const JOB_FIELDS: [&str; 17] = [
    "id",
    "targetVersion",
    "requestId",
    "installSourceRevision",
    "appId",
    "operation",
    "state",
    "phase",
    "progress",
    "command",
    "logTail",
    "logTruncated",
    "error",
    "requestedAt",
    "startedAt",
    "finishedAt",
    "updatedAt",
];

#[derive(Debug, PartialEq, Eq)]
enum ProgressUpdate {
    Ignore,
    Memory,
    Lifecycle,
}

struct ProgressUpdateGate {
    phase: String,
    updated_at: Instant,
}

impl ProgressUpdateGate {
    fn new(phase: impl Into<String>) -> Self {
        Self {
            phase: phase.into(),
            updated_at: Instant::now(),
        }
    }

    fn next_action(
        &mut self,
        phase: &str,
        progress: Option<&controlled_instance_protocol::AppManagementProgress>,
        now: Instant,
    ) -> ProgressUpdate {
        let phase_changed = self.phase != phase;
        let reached_total = progress.is_some_and(|progress| {
            matches!(
                (progress.current, progress.total),
                (Some(current), Some(total)) if total > 0 && current >= total
            )
        });
        if !phase_changed
            && !reached_total
            && now.saturating_duration_since(self.updated_at) < JOB_PROGRESS_PERSIST_INTERVAL
        {
            return ProgressUpdate::Ignore;
        }
        self.phase = phase.to_string();
        self.updated_at = now;
        if phase_changed {
            ProgressUpdate::Lifecycle
        } else {
            ProgressUpdate::Memory
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppManagementRequestError {
    pub code: String,
    pub message: String,
    pub status_code: u16,
    pub details: Option<Box<Value>>,
}

impl AppManagementRequestError {
    fn new(code: &str, message: impl Into<String>, status_code: u16) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            status_code,
            details: None,
        }
    }

    fn details(mut self, details: Value) -> Self {
        self.details = Some(Box::new(details));
        self
    }
}

impl std::fmt::Display for AppManagementRequestError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for AppManagementRequestError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppManagementSession {
    pub id: String,
    pub app_id: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredJobs {
    schema_version: u32,
    jobs: Vec<AppManagementJob>,
}

#[derive(Debug, Clone)]
struct OwnershipCache {
    fingerprint: String,
    source: ManagedAppManagementSource,
    recipe: Option<InstallRecipe>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct AppUpdateTarget {
    capabilities: FinalComputerCapabilities,
    detection: ManagedAppDetectionResult,
    source: ManagedAppManagementSource,
    recipe: InstallRecipe,
    registry: Option<String>,
    source_revision: Option<u64>,
    generation: u64,
    source_generation: u64,
}

type PendingAppUpdate = Arc<OnceCell<Result<ManagedAppUpdateCheck, AppManagementRequestError>>>;

#[derive(Debug)]
struct ManagerState {
    jobs: BTreeMap<String, AppManagementJob>,
    capabilities: FinalComputerCapabilities,
    capabilities_observed_at: Instant,
    ownership: BTreeMap<String, OwnershipCache>,
    update_checks: BTreeMap<String, ManagedAppUpdateState>,
    update_generation: BTreeMap<String, u64>,
    update_source_generation: u64,
    pending_update_checks: BTreeMap<String, (AppUpdateTarget, PendingAppUpdate)>,
    automatic_updates: bool,
    stream_id: String,
    sequence: u64,
}

type Definitions = Arc<dyn Fn() -> Vec<ManagedAppDefinition> + Send + Sync>;
type Sessions = Arc<dyn Fn() -> Vec<AppManagementSession> + Send + Sync>;
type Publisher = Arc<dyn Fn(AppManagementEvent) + Send + Sync>;
type Warning = Arc<dyn Fn(&str) + Send + Sync>;
type RuntimeHook = Arc<dyn Fn(&str) + Send + Sync>;

/// Provider-owned package hooks run under the existing serialized App queue.
/// They must complete before publishing a terminal job or admitting new work.
#[async_trait::async_trait]
pub trait AppPackageLifecycle: Send + Sync {
    async fn before_change(
        &self,
        operation: AppManagementOperation,
    ) -> Result<(), AppRecipeExecutionError>;
    async fn changed(
        &self,
        operation: AppManagementOperation,
        succeeded: bool,
    ) -> Result<(), AppRecipeExecutionError>;
}
type PackageLifecycles = Arc<dyn Fn(&str) -> Option<Arc<dyn AppPackageLifecycle>> + Send + Sync>;

#[derive(Clone)]
pub struct AppManagementManager {
    inner: Arc<Mutex<ManagerState>>,
    state_dir: PathBuf,
    install_base_dir: PathBuf,
    definitions: Definitions,
    sessions: Sessions,
    publish: Publisher,
    warn: Warning,
    runtime_hook: RuntimeHook,
    executor: Arc<dyn AppRecipeRunner>,
    update_checker: Arc<AppUpdateChecker>,
    install_environment: Option<AppInstallEnvironmentManager>,
    queue: Arc<tokio::sync::Mutex<()>>,
    update_discovery: Arc<tokio::sync::Mutex<()>>,
    package_lifecycles: PackageLifecycles,
}

impl AppManagementManager {
    pub fn with_package_lifecycles(
        mut self,
        hooks: impl Fn(&str) -> Option<Arc<dyn AppPackageLifecycle>> + Send + Sync + 'static,
    ) -> Self {
        self.package_lifecycles = Arc::new(hooks);
        self
    }

    pub fn new(
        state_dir: impl Into<PathBuf>,
        install_base_dir: impl Into<PathBuf>,
        sessions: impl Fn() -> Vec<AppManagementSession> + Send + Sync + 'static,
        publish: impl Fn(AppManagementEvent) + Send + Sync + 'static,
    ) -> Self {
        Self::with_parts(
            state_dir,
            install_base_dir,
            Arc::new(builtin_managed_app_definitions),
            Arc::new(sessions),
            Arc::new(publish),
            Arc::new(|message| tracing::warn!(message, "app management warning")),
            Arc::new(|_| {}),
            None,
        )
    }

    pub fn new_with_runtime_hook(
        state_dir: impl Into<PathBuf>,
        install_base_dir: impl Into<PathBuf>,
        sessions: impl Fn() -> Vec<AppManagementSession> + Send + Sync + 'static,
        publish: impl Fn(AppManagementEvent) + Send + Sync + 'static,
        runtime_hook: impl Fn(&str) + Send + Sync + 'static,
    ) -> Self {
        Self::with_parts(
            state_dir,
            install_base_dir,
            Arc::new(builtin_managed_app_definitions),
            Arc::new(sessions),
            Arc::new(publish),
            Arc::new(|message| tracing::warn!(message, "app management warning")),
            Arc::new(runtime_hook),
            None,
        )
    }

    pub fn new_with_runtime_hook_and_install_environment(
        state_dir: impl Into<PathBuf>,
        install_base_dir: impl Into<PathBuf>,
        sessions: impl Fn() -> Vec<AppManagementSession> + Send + Sync + 'static,
        publish: impl Fn(AppManagementEvent) + Send + Sync + 'static,
        runtime_hook: impl Fn(&str) + Send + Sync + 'static,
        install_environment: AppInstallEnvironmentManager,
    ) -> Self {
        Self::with_parts(
            state_dir,
            install_base_dir,
            Arc::new(builtin_managed_app_definitions),
            Arc::new(sessions),
            Arc::new(publish),
            Arc::new(|message| tracing::warn!(message, "app management warning")),
            Arc::new(runtime_hook),
            Some(install_environment),
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn with_parts(
        state_dir: impl Into<PathBuf>,
        install_base_dir: impl Into<PathBuf>,
        definitions: Definitions,
        sessions: Sessions,
        publish: Publisher,
        warn: Warning,
        runtime_hook: RuntimeHook,
        install_environment: Option<AppInstallEnvironmentManager>,
    ) -> Self {
        let state_dir = state_dir.into();
        let install_base_dir = install_base_dir.into();
        if !crate::archive_transaction::recover_all(&state_dir, &install_base_dir).is_empty() {
            warn("Some archive transactions require recovery; affected apps remain unavailable.");
        }
        let jobs = load_jobs(&state_dir, &warn);
        let capabilities = install_environment
            .as_ref()
            .map(|environment| {
                environment.augment_capabilities(detect_final_computer_capabilities_sync())
            })
            .unwrap_or_else(detect_final_computer_capabilities_sync);
        let state = ManagerState {
            jobs,
            capabilities,
            capabilities_observed_at: Instant::now(),
            ownership: BTreeMap::new(),
            update_checks: BTreeMap::new(),
            update_generation: BTreeMap::new(),
            update_source_generation: 0,
            pending_update_checks: BTreeMap::new(),
            automatic_updates: false,
            stream_id: format!("appstream_{}", uuid::Uuid::new_v4().simple()),
            sequence: 0,
        };
        let executor = if let Some(environment) = install_environment.as_ref() {
            AppRecipeExecutor::new(install_base_dir.clone(), state_dir.clone())
                .with_install_environment(environment.clone())
        } else {
            AppRecipeExecutor::new(install_base_dir.clone(), state_dir.clone())
        };
        let manager = Self {
            inner: Arc::new(Mutex::new(state)),
            state_dir: state_dir.clone(),
            install_base_dir: install_base_dir.clone(),
            definitions,
            sessions,
            publish,
            warn,
            runtime_hook,
            package_lifecycles: Arc::new(|_| None),
            executor: Arc::new(executor),
            update_checker: Arc::new(
                install_environment
                    .as_ref()
                    .map(|environment| {
                        AppUpdateChecker::new()
                            .with_install_environment(state_dir.clone(), environment.clone())
                    })
                    .unwrap_or_default(),
            ),
            install_environment,
            queue: Arc::new(tokio::sync::Mutex::new(())),
            update_discovery: Arc::new(tokio::sync::Mutex::new(())),
        };
        manager.recover_interrupted();
        manager
    }

    pub fn snapshot(&self) -> AppManagementSnapshot {
        let definitions = (self.definitions)();
        let mut state = self.lock();
        snapshot_locked(
            &definitions,
            &mut state,
            &self.install_base_dir,
            &self.state_dir,
            self.install_environment.as_ref(),
        )
    }

    pub async fn refresh_snapshot(&self, force_capabilities: bool) -> AppManagementSnapshot {
        let definitions = (self.definitions)();
        let stale = self.lock().capabilities_observed_at.elapsed() >= Duration::from_secs(10);
        if force_capabilities || stale {
            let capabilities = detect_final_computer_capabilities().await;
            let capabilities = self
                .install_environment
                .as_ref()
                .map(|environment| environment.augment_capabilities(capabilities.clone()))
                .unwrap_or(capabilities);
            let mut state = self.lock();
            state.capabilities = capabilities;
            state.capabilities_observed_at = Instant::now();
        }
        let capabilities = self.lock().capabilities.clone();
        let target = detect_managed_app_recipe_target(capabilities.platform);
        let runtime_overrides = self
            .install_environment
            .as_ref()
            .map(AppInstallEnvironmentManager::runtime_overrides);
        let detections = definitions
            .iter()
            .map(|definition| {
                (
                    definition.clone(),
                    detect_managed_app_with_managed_root_for_target_and_env(
                        definition,
                        Some(&self.install_base_dir),
                        capabilities.platform,
                        capabilities.arch,
                        target,
                        runtime_overrides.as_ref(),
                    ),
                )
            })
            .collect::<Vec<_>>();
        let ownership_context = ManagedAppOwnershipContext {
            state_dir: &self.state_dir,
            install_base_dir: &self.install_base_dir,
        };
        let ownership = join_all(detections.iter().map(|(definition, detection)| {
            detect_managed_app_ownership_with_context(
                definition,
                detection,
                &capabilities,
                Some(&ownership_context),
            )
        }))
        .await;
        let mut state = self.lock();
        for ((definition, detection), ownership) in detections.into_iter().zip(ownership) {
            let fingerprint = ownership_fingerprint(&detection, &state.capabilities);
            state.ownership.insert(
                definition.launcher.id,
                OwnershipCache {
                    fingerprint,
                    source: ownership.source,
                    recipe: ownership.recipe,
                },
            );
        }
        snapshot_locked(
            &definitions,
            &mut state,
            &self.install_base_dir,
            &self.state_dir,
            self.install_environment.as_ref(),
        )
    }

    pub fn has_active_operation(&self, app_id: &str) -> bool {
        self.lock()
            .jobs
            .values()
            .any(|job| job.app_id == app_id && ACTIVE_STATES.contains(&job.state))
    }

    pub fn get_job(&self, job_id: &str) -> Result<AppManagementJob, AppManagementRequestError> {
        self.lock().jobs.get(job_id).cloned().ok_or_else(|| {
            AppManagementRequestError::new(
                "app_job_not_found",
                "App management job not found.",
                404,
            )
        })
    }

    fn update_target(&self, app_id: &str) -> Result<AppUpdateTarget, AppManagementRequestError> {
        let definitions = (self.definitions)();
        let definition = definitions
            .iter()
            .find(|definition| definition.launcher.id == app_id)
            .cloned()
            .ok_or_else(|| {
                AppManagementRequestError::new(
                    "unknown_app",
                    "The requested built-in app does not exist.",
                    404,
                )
            })?;
        let state = self.lock();
        let runtime_overrides = self
            .install_environment
            .as_ref()
            .map(AppInstallEnvironmentManager::runtime_overrides);
        let (capabilities, detection, selected, source) = {
            let target = detect_managed_app_recipe_target(state.capabilities.platform);
            let detection = detect_managed_app_with_managed_root_for_target_and_env(
                &definition,
                Some(&self.install_base_dir),
                state.capabilities.platform,
                state.capabilities.arch,
                target,
                runtime_overrides.as_ref(),
            );
            let selected = select_install_recipe(&definition, &state.capabilities);
            let fingerprint = ownership_fingerprint(&detection, &state.capabilities);
            let cached = state.ownership.get(app_id);
            let source = management_source(&detection, &selected.recipe, cached, &fingerprint);
            (state.capabilities.clone(), detection, selected, source)
        };
        let projection =
            managed_app_projection(&definition, &detection, &capabilities, Some(source));
        if selected.recipe.is_none()
            || projection.can_update != Some(true)
            || selected.recipe.as_ref().is_some_and(|recipe| {
                installed_selection(&self.install_base_dir, app_id, recipe)
                    .is_some_and(|(_, pinned)| pinned)
            })
            || state
                .jobs
                .values()
                .any(|job| job.app_id == app_id && ACTIVE_STATES.contains(&job.state))
        {
            let reason = projection
                .update_reason
                .clone()
                .unwrap_or(ManagedAppActionReason {
                    code: ManagedAppActionReasonCode::NotInstalled,
                    message: "The requested app update check is unavailable.".to_string(),
                });
            return Err(AppManagementRequestError::new(
                "app_operation_unavailable",
                projection
                    .update_reason
                    .as_ref()
                    .map(|reason| reason.message.clone())
                    .unwrap_or_else(|| {
                        "The requested app update check is unavailable.".to_string()
                    }),
                409,
            )
            .details(json!({ "reason": reason })));
        }
        let install_policy = self
            .install_environment
            .as_ref()
            .map(AppInstallEnvironmentManager::create_execution_policy);
        Ok(AppUpdateTarget {
            capabilities,
            detection,
            source,
            recipe: selected.recipe.expect("selected recipe"),
            registry: install_policy
                .as_ref()
                .and_then(|policy| policy.effective.npm_registry.clone()),
            source_revision: install_policy.map(|policy| policy.revision),
            generation: state
                .update_generation
                .get(app_id)
                .copied()
                .unwrap_or_default(),
            source_generation: state.update_source_generation,
        })
    }

    pub async fn check_for_update(
        &self,
        app_id: &str,
    ) -> Result<ManagedAppUpdateCheck, AppManagementRequestError> {
        self.refresh_snapshot(false).await;
        self.check_ready_app_for_update(app_id).await
    }

    async fn check_ready_app_for_update(
        &self,
        app_id: &str,
    ) -> Result<ManagedAppUpdateCheck, AppManagementRequestError> {
        let target = self.update_target(app_id)?;
        let pending = {
            let mut state = self.lock();
            let entry = state
                .pending_update_checks
                .entry(app_id.to_string())
                .or_insert_with(|| (target.clone(), Arc::new(OnceCell::new())));
            if entry.0 != target {
                *entry = (target.clone(), Arc::new(OnceCell::new()));
            }
            entry.1.clone()
        };
        let result = pending
            .get_or_init(|| self.probe_app_update(app_id, &target))
            .await
            .clone();
        let mut state = self.lock();
        if state
            .pending_update_checks
            .get(app_id)
            .is_some_and(|(_, current)| Arc::ptr_eq(current, &pending))
        {
            state.pending_update_checks.remove(app_id);
        }
        result
    }

    async fn probe_app_update(
        &self,
        app_id: &str,
        target: &AppUpdateTarget,
    ) -> Result<ManagedAppUpdateCheck, AppManagementRequestError> {
        let selected_recipe = &target.recipe;
        let capabilities = &target.capabilities;
        let registry = target.registry.as_deref();
        let outcome =
            match resolve_app_recipe(app_id, selected_recipe, capabilities, registry, "latest")
                .await
            {
                Ok(recipe) => {
                    self.update_checker
                        .check_with_install_root(
                            &recipe,
                            capabilities,
                            Some((app_id, &self.install_base_dir)),
                        )
                        .await
                }
                Err(error) => AppUpdateCheckResult::new(
                    controlled_instance_protocol::ManagedAppUpdateStatus::Unknown,
                )
                .reason(error.to_string()),
            };
        if !self
            .update_target(app_id)
            .is_ok_and(|current| current == *target)
        {
            return Err(AppManagementRequestError::new(
                "app_update_check_stale",
                "The app or its update source changed during the check.",
                409,
            ));
        }
        let state_value = update_state(outcome);
        let mut state = self.lock();
        if state.update_source_generation != target.source_generation
            || state
                .update_generation
                .get(app_id)
                .copied()
                .unwrap_or_default()
                != target.generation
        {
            return Err(AppManagementRequestError::new(
                "app_update_check_stale",
                "The app or its update source changed during the check.",
                409,
            ));
        }
        state
            .update_checks
            .insert(app_id.to_string(), state_value.clone());
        self.emit_locked(&mut state, None, true);
        Ok(ManagedAppUpdateCheck {
            app_id: app_id.to_string(),
            status: state_value.status,
            installed_version: state_value.installed_version,
            latest_version: state_value.latest_version,
            checked_at: state_value.checked_at,
            reason: state_value.reason,
        })
    }

    pub async fn check_managed_app_updates(&self) {
        let _guard = self.update_discovery.lock().await;
        let snapshot = self.refresh_snapshot(false).await;
        for app in snapshot.apps {
            if app.can_update == Some(true) && app.active_job_id.is_none() {
                let _ = self.check_ready_app_for_update(&app.id).await;
            }
        }
    }

    pub async fn run_update_discovery(&self, mut shutdown: tokio::sync::watch::Receiver<bool>) {
        self.lock().automatic_updates = true;
        loop {
            if *shutdown.borrow() {
                break;
            }
            tokio::select! {
                _ = shutdown.changed() => break,
                _ = self.check_managed_app_updates() => {}
            }
            let jitter = (uuid::Uuid::new_v4().as_u128() % 4320) as u64;
            tokio::select! {
                _ = shutdown.changed() => break,
                _ = tokio::time::sleep(Duration::from_secs(19_440 + jitter)) => {}
            }
        }
        self.lock().automatic_updates = false;
    }

    pub fn refresh_update_sources(&self) {
        let enabled = {
            let mut state = self.lock();
            state.update_source_generation += 1;
            state.update_checks.clear();
            self.emit_locked(&mut state, None, true);
            state.automatic_updates
        };
        if enabled {
            let manager = self.clone();
            tokio::spawn(async move {
                manager.check_managed_app_updates().await;
            });
        }
    }

    pub async fn request(
        &self,
        app_id: &str,
        operation: AppManagementOperation,
        input: AppManagementOperationRequest,
    ) -> Result<AppManagementJob, AppManagementRequestError> {
        // An active job owns its journal until it reaches a terminal state. Only
        // an idle manager may declare the journal unrecoverable.
        let idle = !self
            .lock()
            .jobs
            .values()
            .any(|job| ACTIVE_STATES.contains(&job.state));
        if idle {
            if let Ok(_queue) = self.queue.try_lock() {
                crate::archive_transaction::recover_all(&self.state_dir, &self.install_base_dir);
            }
            if crate::archive_transaction::pending(&self.state_dir, app_id) {
                return Err(AppManagementRequestError::new(
                    "app_recovery_failed",
                    "The prior archive transaction could not be recovered.",
                    409,
                ));
            }
        }
        let request_id = input
            .request_id
            .as_deref()
            .map(normalize_request_id)
            .transpose()?;
        self.refresh_snapshot(false).await;
        let definitions = (self.definitions)();
        let definition = definitions
            .iter()
            .find(|definition| definition.launcher.id == app_id)
            .cloned()
            .ok_or_else(|| {
                AppManagementRequestError::new(
                    "unknown_app",
                    "The requested built-in app does not exist.",
                    404,
                )
            })?;
        let mut state = self.lock();
        if let Some(request_id) = request_id.as_deref() {
            if let Some(prior) = state
                .jobs
                .values()
                .find(|job| job.request_id.as_deref() == Some(request_id))
            {
                if prior.app_id == app_id
                    && prior.operation == operation
                    && prior.target_version == input.target_version
                {
                    return Ok(prior.clone());
                }
                return Err(AppManagementRequestError::new(
                    "app_request_id_conflict",
                    "The app management request id is already bound to a different operation.",
                    409,
                )
                .details(json!({
                    "jobId": prior.id,
                    "appId": prior.app_id,
                    "operation": operation_name(prior.operation),
                })));
            }
        }
        if let Some(active) = state
            .jobs
            .values()
            .find(|job| job.app_id == app_id && ACTIVE_STATES.contains(&job.state))
        {
            if active.operation == operation && active.target_version == input.target_version {
                return Ok(active.clone());
            }
            return Err(AppManagementRequestError::new(
                "app_operation_conflict",
                "A conflicting app operation is already active.",
                409,
            )
            .details(json!({ "activeJobId": active.id })));
        }
        if operation != AppManagementOperation::Install {
            let running = (self.sessions)()
                .into_iter()
                .filter(|session| {
                    session.app_id == app_id
                        && matches!(session.status.as_str(), "created" | "running" | "stopping")
                })
                .collect::<Vec<_>>();
            if !running.is_empty() {
                return Err(AppManagementRequestError::new(
                    "app_sessions_running",
                    "The app has running sessions and cannot be changed.",
                    409,
                )
                .details(json!({
                    "sessionIds": running.into_iter().map(|session| session.id).collect::<Vec<_>>()
                })));
            }
        }
        let target = detect_managed_app_recipe_target(state.capabilities.platform);
        let runtime_overrides = self
            .install_environment
            .as_ref()
            .map(AppInstallEnvironmentManager::runtime_overrides);
        let detection = detect_managed_app_with_managed_root_for_target_and_env(
            &definition,
            Some(&self.install_base_dir),
            state.capabilities.platform,
            state.capabilities.arch,
            target,
            runtime_overrides.as_ref(),
        );
        let selected = select_install_recipe(&definition, &state.capabilities);
        let fingerprint = ownership_fingerprint(&detection, &state.capabilities);
        let cached = state.ownership.get(app_id).cloned();
        let source = management_source(&detection, &selected.recipe, cached.as_ref(), &fingerprint);
        let projection =
            managed_app_projection(&definition, &detection, &state.capabilities, Some(source));
        let operation_recipe = if operation == AppManagementOperation::Uninstall
            && cached
                .as_ref()
                .is_some_and(|cached| cached.fingerprint == fingerprint)
        {
            cached
                .and_then(|cached| cached.recipe)
                .or(selected.recipe.clone())
        } else {
            selected.recipe.clone()
        };
        let availability = match operation {
            AppManagementOperation::Install => {
                (projection.can_install, projection.install_reason.clone())
            }
            AppManagementOperation::Uninstall => (
                projection.can_uninstall,
                projection.uninstall_reason.clone(),
            ),
            AppManagementOperation::Update => (
                projection.can_update == Some(true),
                projection.update_reason.clone(),
            ),
        };
        if operation_recipe.is_none() || !availability.0 {
            let reason = availability.1;
            return Err(AppManagementRequestError::new(
                "app_operation_unavailable",
                reason
                    .as_ref()
                    .map(|reason| reason.message.clone())
                    .unwrap_or_else(|| "The requested app operation is unavailable.".to_string()),
                409,
            )
            .details(json!({ "reason": reason })));
        }
        let recipe = operation_recipe.expect("checked recipe");
        let range = version_range(app_id, &recipe);
        if let Some(target) = input.target_version.as_deref() {
            if operation == AppManagementOperation::Uninstall
                || range.is_none_or(|range| target != "latest" && !range.allows(target))
            {
                return Err(AppManagementRequestError::new(
                    "app_version_invalid",
                    range.map_or_else(
                        || "Version selection is unavailable.".to_owned(),
                        |range| format!("Expected latest or an exact version {range}."),
                    ),
                    400,
                ));
            }
        } else if operation == AppManagementOperation::Update
            && installed_selection(&self.install_base_dir, app_id, &recipe)
                .is_some_and(|(_, pinned)| pinned)
        {
            return Err(AppManagementRequestError::new(
                "app_version_pinned",
                "An explicit version selection is required for this app.",
                409,
            ));
        }
        let timestamp = now();
        let install_policy = self
            .install_environment
            .as_ref()
            .map(AppInstallEnvironmentManager::create_execution_policy);
        let job = AppManagementJob {
            id: mint_entity_id("appjob"),
            target_version: input.target_version,
            request_id,
            install_source_revision: install_policy.as_ref().map(|policy| policy.revision),
            app_id: app_id.to_string(),
            operation,
            state: AppManagementJobState::Queued,
            phase: None,
            progress: None,
            command: None,
            log_tail: None,
            log_truncated: None,
            error: None,
            requested_at: timestamp.clone(),
            started_at: None,
            finished_at: None,
            updated_at: timestamp,
        };
        state.jobs.insert(job.id.clone(), job.clone());
        if let Err(error) = persist_jobs(&self.state_dir, &state.jobs) {
            state.jobs.remove(&job.id);
            return Err(AppManagementRequestError::new(
                "app_job_store_write_failed",
                format!("The app management job store could not be written: {error}"),
                500,
            ));
        }
        state.update_checks.remove(app_id);
        *state
            .update_generation
            .entry(app_id.to_string())
            .or_default() += 1;
        self.emit_locked(&mut state, Some(&job), true);
        drop(state);
        let manager = self.clone();
        let job_id = job.id.clone();
        let operation = job.operation;
        tokio::spawn(async move {
            manager
                .run_job(job_id, definition, operation, recipe, install_policy)
                .await;
        });
        Ok(job)
    }

    pub fn snapshot_event(&self) -> AppManagementEvent {
        let snapshot = self.snapshot();
        AppManagementEvent {
            event_type: "app-management".to_string(),
            stream_id: snapshot.stream_id.clone(),
            sequence: snapshot.sequence,
            observed_at: snapshot.observed_at.clone(),
            job: None,
            snapshot: Some(snapshot),
        }
    }

    pub fn publish_snapshot(&self) -> AppManagementEvent {
        let definitions = (self.definitions)();
        let mut state = self.lock();
        state.sequence = state.sequence.saturating_add(1);
        let sequence = state.sequence;
        let observed_at = now();
        let snapshot = snapshot_locked(
            &definitions,
            &mut state,
            &self.install_base_dir,
            &self.state_dir,
            self.install_environment.as_ref(),
        );
        let event = AppManagementEvent {
            event_type: "app-management".to_string(),
            stream_id: snapshot.stream_id.clone(),
            sequence,
            observed_at,
            job: None,
            snapshot: Some(snapshot),
        };
        (self.publish)(event.clone());
        event
    }

    async fn run_job(
        &self,
        job_id: String,
        definition: ManagedAppDefinition,
        operation: AppManagementOperation,
        recipe: InstallRecipe,
        install_policy: Option<AppInstallExecutionPolicy>,
    ) {
        let _queue = self.queue.lock().await;
        let pending_output = Arc::new(Mutex::new(String::new()));
        let stop_flush = Arc::new(tokio::sync::Notify::new());
        let flush_task = {
            let manager = self.clone();
            let job_id = job_id.clone();
            let pending_output = pending_output.clone();
            let stop_flush = stop_flush.clone();
            tokio::spawn(async move {
                loop {
                    tokio::select! {
                        _ = tokio::time::sleep(Duration::from_millis(100)) => {
                            manager.flush_output(&job_id, &pending_output);
                        }
                        _ = stop_flush.notified() => {
                            manager.flush_output(&job_id, &pending_output);
                            break;
                        }
                    }
                }
            })
        };
        let timestamp = now();
        if let Some(job) = self.update_job(&job_id, |job| {
            job.state = AppManagementJobState::Running;
            job.phase = Some("starting".to_string());
            job.started_at = Some(timestamp.clone());
            job.updated_at = timestamp.clone();
        }) {
            self.emit(Some(&job), true);
        }
        let target_version = self
            .get_job(&job_id)
            .expect("running job")
            .target_version
            .unwrap_or_else(|| "latest".to_owned());
        let context = AppRecipeExecutionContext {
            pinned: target_version != "latest",
            app_id: definition.launcher.id.clone(),
            capabilities: self.lock().capabilities.clone(),
            on_phase: Some({
                let manager = self.clone();
                let job_id = job_id.clone();
                let pending_output = pending_output.clone();
                let progress_gate = Arc::new(Mutex::new(ProgressUpdateGate::new("starting")));
                Arc::new(move |phase, progress| {
                    let action = progress_gate
                        .lock()
                        .map(|mut gate| gate.next_action(phase, progress.as_ref(), Instant::now()))
                        .unwrap_or(ProgressUpdate::Lifecycle);
                    if action == ProgressUpdate::Ignore {
                        return;
                    }
                    manager.flush_output(&job_id, &pending_output);
                    let update = |job: &mut AppManagementJob| {
                        job.phase = Some(phase.to_string());
                        job.progress = progress.clone();
                        job.updated_at = now();
                    };
                    let job = match action {
                        ProgressUpdate::Ignore => unreachable!("ignored progress returned above"),
                        ProgressUpdate::Memory => manager.update_job_in_memory(&job_id, update),
                        ProgressUpdate::Lifecycle => manager.update_job(&job_id, update),
                    };
                    if let Some(job) = job {
                        manager.emit(Some(&job), false);
                    }
                })
            }),
            on_command: Some({
                let manager = self.clone();
                let job_id = job_id.clone();
                let pending_output = pending_output.clone();
                Arc::new(move |command: AppManagementCommand| {
                    manager.flush_output(&job_id, &pending_output);
                    if let Some(job) = manager.update_job(&job_id, |job| {
                        let prefix = job
                            .log_tail
                            .as_ref()
                            .filter(|value| !value.ends_with('\n'))
                            .map(|_| "\n")
                            .unwrap_or("");
                        append_job_log(job, &format!("{prefix}$ {}\n", command_line(&command)));
                        job.command = Some(command);
                        job.updated_at = now();
                    }) {
                        manager.emit(Some(&job), false);
                    }
                })
            }),
            on_output: Some({
                let pending_output = pending_output.clone();
                Arc::new(move |_stream, chunk| {
                    if let Ok(mut pending) = pending_output.lock() {
                        pending.push_str(chunk);
                    }
                })
            }),
        };
        let busy = operation != AppManagementOperation::Install
            && (self.sessions)().iter().any(|session| {
                session.app_id == definition.launcher.id
                    && matches!(session.status.as_str(), "created" | "running" | "stopping")
            });
        let resolved_recipe = if busy {
            Err(AppRecipeExecutionError::new(
                "app_sessions_running",
                "The app has running sessions and cannot be changed.",
                true,
            ))
        } else if operation != AppManagementOperation::Uninstall {
            let registry = install_policy
                .as_ref()
                .and_then(|policy| policy.effective.npm_registry.as_deref());
            resolve_app_recipe(
                &definition.launcher.id,
                &recipe,
                &context.capabilities,
                registry,
                &target_version,
            )
            .await
            .map_err(|error| {
                AppRecipeExecutionError::new("npm_registry_unavailable", error.to_string(), true)
            })
        } else {
            Ok(recipe)
        };
        let lifecycle = (self.package_lifecycles)(&definition.launcher.id);
        let result = match resolved_recipe {
            Err(error) => Err(error),
            Ok(recipe) => {
                let preparation = if let Some(hook) = &lifecycle {
                    hook.before_change(operation).await
                } else {
                    Ok(())
                };
                match preparation {
                    Err(error) => Err(error),
                    Ok(()) => {
                        if operation != AppManagementOperation::Install {
                            (self.runtime_hook)(&definition.launcher.id);
                        }
                        self.executor
                            .execute_with_policy(
                                operation,
                                &recipe,
                                &context,
                                install_policy.as_ref(),
                            )
                            .await
                    }
                }
            }
        };
        if result.is_ok() {
            (self.runtime_hook)(&definition.launcher.id);
        }
        // Keep a permit when a fast archive operation finishes before the
        // output task first polls; notify_waiters would lose that wakeup.
        stop_flush.notify_one();
        let _ = flush_task.await;
        let mut terminal = match result {
            Ok(_) => {
                let target = detect_managed_app_recipe_target(context.capabilities.platform);
                let runtime_overrides = self
                    .install_environment
                    .as_ref()
                    .map(AppInstallEnvironmentManager::runtime_overrides);
                let detection = detect_managed_app_with_managed_root_for_target_and_env(
                    &definition,
                    Some(&self.install_base_dir),
                    context.capabilities.platform,
                    context.capabilities.arch,
                    target,
                    runtime_overrides.as_ref(),
                );
                let satisfied = if operation == AppManagementOperation::Uninstall {
                    detection.state == controlled_instance_protocol::ManagedAppState::NotInstalled
                } else {
                    detection.state == controlled_instance_protocol::ManagedAppState::Installed
                };
                if !satisfied {
                    Err(AppRecipeExecutionError::new(
                        "postcondition_failed",
                        format!(
                            "App {} completed but detection did not confirm the required state.",
                            operation_name(operation)
                        ),
                        true,
                    ))
                } else {
                    let capabilities = detect_final_computer_capabilities().await;
                    let ownership = detect_managed_app_ownership_with_context(
                        &definition,
                        &detection,
                        &capabilities,
                        Some(&ManagedAppOwnershipContext {
                            state_dir: &self.state_dir,
                            install_base_dir: &self.install_base_dir,
                        }),
                    )
                    .await;
                    {
                        let mut state = self.lock();
                        state.capabilities = capabilities;
                        state.capabilities_observed_at = Instant::now();
                        let fingerprint = ownership_fingerprint(&detection, &state.capabilities);
                        state.ownership.insert(
                            definition.launcher.id.clone(),
                            OwnershipCache {
                                fingerprint,
                                source: ownership.source,
                                recipe: ownership.recipe,
                            },
                        );
                    }
                    Ok(())
                }
            }
            Err(error) => Err(error),
        };
        if let Some(hook) = &lifecycle {
            let succeeded = terminal.is_ok();
            if let Err(error) = hook.changed(operation, succeeded).await {
                if succeeded {
                    if hook.changed(operation, false).await.is_err() {
                        (self.warn)("App failure cleanup did not complete.");
                    }
                    terminal = Err(error);
                } else {
                    (self.warn)("App failure cleanup did not complete.");
                }
            }
        }
        let finished_at = now();
        if let Some(job) = self.update_job(&job_id, |job| {
            job.finished_at = Some(finished_at.clone());
            job.updated_at = finished_at;
            job.progress = None;
            match &terminal {
                Ok(()) => {
                    job.state = AppManagementJobState::Succeeded;
                    job.phase = Some("verify".to_string());
                }
                Err(error) => {
                    job.state = AppManagementJobState::Failed;
                    job.error = Some(AppManagementError {
                        code: error.code.clone(),
                        message: error.message.clone(),
                        retryable: error.retryable,
                        session_ids: None,
                    });
                }
            }
        }) {
            self.lock().update_checks.remove(&job.app_id);
            self.emit(Some(&job), true);
            if self.lock().automatic_updates {
                let manager = self.clone();
                tokio::spawn(async move {
                    let _ = manager.check_for_update(&job.app_id).await;
                });
            }
        }
    }

    fn update_job(
        &self,
        job_id: &str,
        update: impl FnOnce(&mut AppManagementJob),
    ) -> Option<AppManagementJob> {
        let mut state = self.lock();
        let job = state.jobs.get_mut(job_id)?;
        update(job);
        let job = job.clone();
        persist_jobs_best_effort(&self.state_dir, &state.jobs, &self.warn);
        Some(job)
    }

    fn update_job_in_memory(
        &self,
        job_id: &str,
        update: impl FnOnce(&mut AppManagementJob),
    ) -> Option<AppManagementJob> {
        let mut state = self.lock();
        let job = state.jobs.get_mut(job_id)?;
        update(job);
        Some(job.clone())
    }

    fn flush_output(&self, job_id: &str, pending: &Arc<Mutex<String>>) {
        let output = pending
            .lock()
            .map(|mut pending| std::mem::take(&mut *pending))
            .unwrap_or_default();
        if output.is_empty() {
            return;
        }
        if let Some(job) = self.update_job(job_id, |job| {
            append_job_log(job, &output);
            job.updated_at = now();
        }) {
            self.emit(Some(&job), false);
        }
    }

    fn emit(&self, job: Option<&AppManagementJob>, include_snapshot: bool) {
        let mut state = self.lock();
        self.emit_locked(&mut state, job, include_snapshot);
    }

    fn emit_locked(
        &self,
        state: &mut ManagerState,
        job: Option<&AppManagementJob>,
        include_snapshot: bool,
    ) {
        state.sequence = state.sequence.saturating_add(1);
        let sequence = state.sequence;
        let observed_at = now();
        let snapshot = include_snapshot.then(|| {
            let definitions = (self.definitions)();
            snapshot_locked(
                &definitions,
                state,
                &self.install_base_dir,
                &self.state_dir,
                self.install_environment.as_ref(),
            )
        });
        let event = AppManagementEvent {
            event_type: "app-management".to_string(),
            stream_id: state.stream_id.clone(),
            sequence,
            observed_at,
            job: job.cloned(),
            snapshot,
        };
        (self.publish)(event);
    }

    fn recover_interrupted(&self) {
        let active = self
            .lock()
            .jobs
            .values()
            .filter(|job| ACTIVE_STATES.contains(&job.state))
            .map(|job| job.id.clone())
            .collect::<Vec<_>>();
        if active.is_empty() {
            return;
        }
        let timestamp = now();
        let mut state = self.lock();
        for id in active {
            if let Some(job) = state.jobs.get_mut(&id) {
                job.state = AppManagementJobState::Interrupted;
                job.progress = None;
                job.error = Some(AppManagementError {
                    code: "controlled_instance_restarted".to_string(),
                    message: "The controlled instance restarted before the operation completed."
                        .to_string(),
                    retryable: true,
                    session_ids: None,
                });
                job.finished_at = Some(timestamp.clone());
                job.updated_at = timestamp.clone();
            }
        }
        persist_jobs_best_effort(&self.state_dir, &state.jobs, &self.warn);
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, ManagerState> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

fn snapshot_locked(
    definitions: &[ManagedAppDefinition],
    state: &mut ManagerState,
    install_base_dir: &Path,
    state_dir: &Path,
    install_environment: Option<&AppInstallEnvironmentManager>,
) -> AppManagementSnapshot {
    let runtime_overrides =
        install_environment.map(AppInstallEnvironmentManager::runtime_overrides);
    let mut jobs = state.jobs.values().cloned().collect::<Vec<_>>();
    jobs.sort_by(|left, right| right.requested_at.cmp(&left.requested_at));
    let active_jobs = jobs
        .iter()
        .filter(|job| ACTIVE_STATES.contains(&job.state))
        .cloned()
        .collect::<Vec<_>>();
    let active_by_app = active_jobs
        .iter()
        .map(|job| (job.app_id.as_str(), job))
        .collect::<BTreeMap<_, _>>();
    let apps = definitions
        .iter()
        .filter(|definition| !definition.hidden_from_app_management)
        .map(|definition| {
            let target = detect_managed_app_recipe_target(state.capabilities.platform);
            let detection = detect_managed_app_with_managed_root_for_target_and_env(
                definition,
                Some(install_base_dir),
                state.capabilities.platform,
                state.capabilities.arch,
                target,
                runtime_overrides.as_ref(),
            );
            let detection =
                if crate::archive_transaction::pending(state_dir, &definition.launcher.id) {
                    ManagedAppDetectionResult {
                        state: controlled_instance_protocol::ManagedAppState::Broken,
                        executable_paths: vec![],
                        version: None,
                    }
                } else {
                    detection
                };
            let fingerprint = ownership_fingerprint(&detection, &state.capabilities);
            let selected = select_install_recipe(definition, &state.capabilities);
            let cached = state.ownership.get(&definition.launcher.id);
            let source = management_source(&detection, &selected.recipe, cached, &fingerprint);
            let mut projection =
                managed_app_projection(definition, &detection, &state.capabilities, Some(source));
            if let Some(recipe) = selected.recipe.as_ref().filter(|recipe| {
                (projection.can_install || projection.can_update == Some(true))
                    && version_range(&projection.id, recipe).is_some()
            }) {
                projection.target_version = Some("latest".to_owned());
                if projection.can_update == Some(true) {
                    if let Some((version, pinned)) =
                        installed_selection(install_base_dir, &projection.id, recipe)
                    {
                        projection.version = Some(version.clone());
                        if pinned {
                            projection.target_version = Some(version);
                            projection.can_update = Some(false);
                        }
                    }
                }
            }
            if projection.can_update == Some(true) {
                projection.update_check = state.update_checks.get(&projection.id).cloned();
            }
            if let Some(active) = active_by_app.get(projection.id.as_str()) {
                projection.can_install = false;
                projection.can_uninstall = false;
                projection.can_update = Some(false);
                projection.install_reason = Some(progress_reason());
                projection.uninstall_reason = Some(progress_reason());
                projection.active_job_id = Some(active.id.clone());
            }
            projection
        })
        .collect::<Vec<_>>();
    AppManagementSnapshot {
        stream_id: state.stream_id.clone(),
        sequence: state.sequence,
        capabilities: state.capabilities.clone(),
        apps,
        active_jobs,
        recent_jobs: jobs
            .into_iter()
            .filter(|job| !ACTIVE_STATES.contains(&job.state))
            .take(50)
            .collect(),
        install_environment: install_environment.map(AppInstallEnvironmentManager::snapshot),
        observed_at: now(),
    }
}

fn progress_reason() -> ManagedAppActionReason {
    ManagedAppActionReason {
        code: ManagedAppActionReasonCode::OperationInProgress,
        message: "An app management operation is already in progress.".to_string(),
    }
}

fn management_source(
    detection: &ManagedAppDetectionResult,
    selected: &Option<InstallRecipe>,
    cached: Option<&OwnershipCache>,
    fingerprint: &str,
) -> ManagedAppManagementSource {
    if detection.state == controlled_instance_protocol::ManagedAppState::NotInstalled {
        return ManagedAppManagementSource::None;
    }
    if matches!(selected, Some(InstallRecipe::Bundled { .. })) {
        return ManagedAppManagementSource::Bundled;
    }
    if cached.is_some_and(|cached| cached.fingerprint == fingerprint) {
        cached
            .map(|cached| cached.source)
            .unwrap_or(ManagedAppManagementSource::External)
    } else {
        ManagedAppManagementSource::External
    }
}

fn ownership_fingerprint(
    detection: &ManagedAppDetectionResult,
    capabilities: &FinalComputerCapabilities,
) -> String {
    serde_json::to_string(&json!({
        "state": detection.state,
        "executablePaths": detection.executable_paths,
        "platform": capabilities.platform,
        "arch": capabilities.arch,
        "privilege": capabilities.privilege,
    }))
    .unwrap_or_default()
}

fn append_job_log(job: &mut AppManagementJob, value: &str) {
    let combined = format!(
        "{}{}",
        job.log_tail.as_deref().unwrap_or_default(),
        sanitize_output(value)
    );
    let truncated = combined.encode_utf16().count() > JOB_LOG_LIMIT;
    job.log_tail = Some(if truncated {
        truncate_utf16_tail(&combined, JOB_LOG_LIMIT)
    } else {
        combined
    });
    if job.log_truncated == Some(true) || truncated {
        job.log_truncated = Some(true);
    }
}

fn sanitize_output(value: &str) -> String {
    let mut output = String::new();
    let mut chars = value.chars().peekable();
    while let Some(character) = chars.next() {
        if character == '\u{1b}' {
            if chars.next() != Some('[') {
                continue;
            }
            for next in chars.by_ref() {
                if ('@'..='~').contains(&next) {
                    break;
                }
            }
            continue;
        }
        if character == '\r' && chars.peek() != Some(&'\n') {
            output.push('\n');
        } else {
            output.push(character);
        }
    }
    output
}

fn command_argument(value: &str) -> String {
    if !value.is_empty()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_./:@%+=,-".contains(&byte))
    {
        value.to_string()
    } else {
        serde_json::to_string(value).unwrap_or_else(|_| format!("{value:?}"))
    }
}

fn command_line(command: &AppManagementCommand) -> String {
    std::iter::once(command.executable.as_str())
        .chain(command.args.iter().map(String::as_str))
        .map(command_argument)
        .collect::<Vec<_>>()
        .join(" ")
}

fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn operation_name(operation: AppManagementOperation) -> &'static str {
    match operation {
        AppManagementOperation::Install => "install",
        AppManagementOperation::Uninstall => "uninstall",
        AppManagementOperation::Update => "update",
    }
}

fn normalize_request_id(value: &str) -> Result<String, AppManagementRequestError> {
    let value = value.trim();
    if value.is_empty()
        || value.chars().count() > 120
        || !value.starts_with(|character: char| character.is_ascii_alphanumeric())
        || !value.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '_' | '.' | ':' | '-')
        })
    {
        return Err(AppManagementRequestError::new(
            "app_management_input_invalid",
            "requestId is invalid.",
            400,
        ));
    }
    Ok(value.to_string())
}

fn jobs_path(state_dir: &Path) -> PathBuf {
    state_dir.join("jobs.json")
}

fn load_jobs(state_dir: &Path, warn: &Warning) -> BTreeMap<String, AppManagementJob> {
    let path = jobs_path(state_dir);
    let stored = match read_json::<Value>(&path) {
        Ok(value) => value,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return BTreeMap::new(),
        Err(error) => {
            warn(&format!(
                "App management job store could not be read: {error}"
            ));
            return BTreeMap::new();
        }
    };
    let Some(source) = stored.as_object() else {
        return BTreeMap::new();
    };
    if source
        .keys()
        .any(|key| !matches!(key.as_str(), "schemaVersion" | "jobs"))
    {
        warn("App management job store contains unknown top-level fields; they were ignored.");
    }
    let Some(candidates) = source.get("jobs").and_then(Value::as_array) else {
        return BTreeMap::new();
    };
    let mut jobs = BTreeMap::new();
    for candidate in candidates {
        let Some(record) = candidate.as_object() else {
            warn("An invalid app management job was ignored.");
            continue;
        };
        let id = record
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .unwrap_or("unknown");
        if record.keys().any(|key| !JOB_FIELDS.contains(&key.as_str())) {
            warn(&format!(
                "App management job {id} contains unknown fields; they were ignored."
            ));
        }
        let sanitized = JOB_FIELDS
            .iter()
            .filter_map(|field| {
                record
                    .get(*field)
                    .map(|value| ((*field).to_string(), value.clone()))
            })
            .collect::<serde_json::Map<_, _>>();
        let parsed = serde_json::from_value::<AppManagementJob>(Value::Object(sanitized));
        match parsed {
            Ok(mut job) => {
                job.progress = None;
                jobs.insert(job.id.clone(), job);
            }
            Err(_) => warn(&format!(
                "App management job {id} is invalid and was ignored."
            )),
        }
    }
    jobs
}

fn persist_jobs(
    state_dir: &Path,
    jobs: &BTreeMap<String, AppManagementJob>,
) -> std::io::Result<()> {
    let mut values = jobs
        .values()
        .cloned()
        .map(|mut job| {
            job.progress = None;
            job
        })
        .collect::<Vec<_>>();
    values.sort_by(|left, right| right.requested_at.cmp(&left.requested_at));
    let stored = StoredJobs {
        schema_version: 1,
        jobs: values,
    };
    write_json_atomic(&jobs_path(state_dir), &stored, Some(0o600))
}

fn persist_jobs_best_effort(
    state_dir: &Path,
    jobs: &BTreeMap<String, AppManagementJob>,
    warn: &Warning,
) {
    if let Err(error) = persist_jobs(state_dir, jobs) {
        warn(&format!(
            "App management job store could not be written: {error}"
        ));
    }
}

fn update_state(outcome: AppUpdateCheckResult) -> ManagedAppUpdateState {
    ManagedAppUpdateState {
        status: outcome.status,
        installed_version: outcome.installed_version,
        latest_version: outcome.latest_version,
        checked_at: now(),
        reason: outcome.reason,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use controlled_instance_protocol::{AppKind, FinalComputerArch, FinalComputerPlatform};
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn definition(id: &str) -> ManagedAppDefinition {
        ManagedAppDefinition {
            launcher: controlled_instance_protocol::AppCatalogItem {
                id: id.to_string(),
                name: id.to_string(),
                kind: AppKind::Tty,
                description: None,
                command: Some("/bin/sh".to_string()),
                args: None,
                cwd: None,
                env: None,
                display: None,
                default_display_target: None,
                automation: None,
                web: None,
            },
            launchable: true,
            hidden_from_app_management: false,
            detection: vec![crate::ManagedAppDetectionRule::LauncherExecutable {
                version_args: vec![],
            }],
            recipes: vec![InstallRecipe::Bundled {
                platforms: vec![FinalComputerPlatform::Linux],
                arches: Some(vec![FinalComputerArch::X64]),
                privilege: None,
            }],
        }
    }

    #[test]
    fn progress_updates_are_throttled_and_kept_outside_the_lifecycle_store() {
        let started = Instant::now();
        let mut gate = ProgressUpdateGate {
            phase: "download".to_string(),
            updated_at: started,
        };
        let partial = controlled_instance_protocol::AppManagementProgress {
            current: Some(50),
            total: Some(100),
            unit: Some("bytes".to_string()),
        };

        assert_eq!(
            gate.next_action(
                "download",
                Some(&partial),
                started + Duration::from_millis(100)
            ),
            ProgressUpdate::Ignore
        );
        assert_eq!(
            gate.next_action(
                "download",
                Some(&partial),
                started + JOB_PROGRESS_PERSIST_INTERVAL
            ),
            ProgressUpdate::Memory
        );
        assert_eq!(
            gate.next_action(
                "download",
                Some(&controlled_instance_protocol::AppManagementProgress {
                    current: Some(100),
                    total: Some(100),
                    unit: Some("bytes".to_string()),
                }),
                started + JOB_PROGRESS_PERSIST_INTERVAL + Duration::from_millis(1)
            ),
            ProgressUpdate::Memory
        );
        assert_eq!(
            gate.next_action(
                "inspect",
                None,
                started + JOB_PROGRESS_PERSIST_INTERVAL + Duration::from_millis(2)
            ),
            ProgressUpdate::Lifecycle
        );
    }

    #[test]
    fn persisted_jobs_omit_runtime_progress() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let job = AppManagementJob {
            id: "appjob_0000000000000".to_string(),
            request_id: None,
            target_version: None,
            install_source_revision: None,
            app_id: "codex".to_string(),
            operation: AppManagementOperation::Install,
            state: AppManagementJobState::Running,
            phase: Some("download".to_string()),
            progress: Some(controlled_instance_protocol::AppManagementProgress {
                current: Some(50),
                total: Some(100),
                unit: Some("bytes".to_string()),
            }),
            command: None,
            log_tail: None,
            log_truncated: None,
            error: None,
            requested_at: now(),
            started_at: None,
            finished_at: None,
            updated_at: now(),
        };
        let jobs = BTreeMap::from([(job.id.clone(), job)]);

        persist_jobs(temporary.path(), &jobs).expect("persist jobs");

        let stored: Value = read_json(&jobs_path(temporary.path())).expect("read jobs");
        assert_eq!(stored["jobs"][0]["phase"], "download");
        assert!(stored["jobs"][0].get("progress").is_none());
    }

    struct RetryRecipeRunner {
        executions: Arc<AtomicUsize>,
        install_root: PathBuf,
        state_dir: PathBuf,
    }

    #[async_trait::async_trait]
    impl AppRecipeRunner for RetryRecipeRunner {
        async fn execute_with_policy(
            &self,
            _operation: AppManagementOperation,
            _recipe: &InstallRecipe,
            context: &AppRecipeExecutionContext,
            _frozen_policy: Option<&AppInstallExecutionPolicy>,
        ) -> Result<String, AppRecipeExecutionError> {
            let execution = self.executions.fetch_add(1, Ordering::SeqCst) + 1;
            if let Some(on_phase) = &context.on_phase {
                on_phase("install-package", None);
            }
            if execution == 2 {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let launcher = self.install_root.join("bin/tool");
                    std::fs::create_dir_all(launcher.parent().expect("launcher directory"))
                        .expect("launcher directory");
                    std::fs::write(&launcher, "#!/bin/sh\nexit 0\n").expect("launcher");
                    std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o700))
                        .expect("launcher permissions");
                    let manifest = self.state_dir.join("manifests/tool.json");
                    std::fs::create_dir_all(manifest.parent().expect("manifest directory"))
                        .expect("manifest directory");
                    std::fs::write(
                        manifest,
                        serde_json::json!({
                            "schemaVersion": 1,
                            "appId": "tool",
                            "installRoot": self.install_root,
                            "files": ["bin/tool"]
                        })
                        .to_string(),
                    )
                    .expect("ownership manifest");
                }
            }
            Ok(String::new())
        }
    }

    struct UpdateRetryRecipeRunner {
        executions: Arc<AtomicUsize>,
        launcher: PathBuf,
    }

    #[async_trait::async_trait]
    impl AppRecipeRunner for UpdateRetryRecipeRunner {
        async fn execute_with_policy(
            &self,
            _operation: AppManagementOperation,
            _recipe: &InstallRecipe,
            context: &AppRecipeExecutionContext,
            _frozen_policy: Option<&AppInstallExecutionPolicy>,
        ) -> Result<String, AppRecipeExecutionError> {
            let execution = self.executions.fetch_add(1, Ordering::SeqCst) + 1;
            if let Some(on_phase) = &context.on_phase {
                on_phase("update-package", None);
            }
            if execution == 1 {
                return Err(AppRecipeExecutionError::new(
                    "update_failed",
                    "simulated update failure",
                    true,
                ));
            }
            std::fs::write(&self.launcher, "#!/bin/sh\necho 2.0.0\n").expect("updated launcher");
            Ok(String::new())
        }
    }

    struct TerminalLifecycle {
        name: String,
        order: Arc<Mutex<Vec<String>>>,
    }

    #[async_trait::async_trait]
    impl AppPackageLifecycle for TerminalLifecycle {
        async fn before_change(
            &self,
            _: AppManagementOperation,
        ) -> Result<(), AppRecipeExecutionError> {
            self.order.lock().unwrap().push("drain".to_string());
            if matches!(self.name.as_str(), "drain-failure" | "rollback-failure") {
                return Err(AppRecipeExecutionError::new(
                    "drain_failed",
                    "simulated drain failure",
                    true,
                ));
            }
            Ok(())
        }

        async fn changed(
            &self,
            _: AppManagementOperation,
            succeeded: bool,
        ) -> Result<(), AppRecipeExecutionError> {
            self.order
                .lock()
                .unwrap()
                .push(format!("cleanup:{succeeded}"));
            if matches!(self.name.as_str(), "cleanup-failure" | "rollback-failure") {
                return Err(AppRecipeExecutionError::new(
                    "cleanup_failed",
                    "simulated cleanup failure",
                    false,
                ));
            }
            Ok(())
        }
    }

    struct TerminalRecipeRunner {
        state_dir: PathBuf,
        install_base_dir: PathBuf,
        order: Arc<Mutex<Vec<String>>>,
        executions: Arc<AtomicUsize>,
    }

    #[async_trait::async_trait]
    impl AppRecipeRunner for TerminalRecipeRunner {
        async fn execute_with_policy(
            &self,
            _: AppManagementOperation,
            _: &InstallRecipe,
            _: &AppRecipeExecutionContext,
            _: Option<&AppInstallExecutionPolicy>,
        ) -> Result<String, AppRecipeExecutionError> {
            self.order.lock().unwrap().push("execute".to_string());
            self.executions.fetch_add(1, Ordering::SeqCst);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;

                let launcher = self.install_base_dir.join("tool/bin/tool");
                std::fs::create_dir_all(launcher.parent().expect("launcher directory"))
                    .expect("launcher directory");
                std::fs::write(&launcher, "#!/bin/sh\nexit 0\n").expect("launcher");
                std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o700))
                    .expect("launcher permissions");
                let manifest = self.state_dir.join("manifests/tool.json");
                std::fs::create_dir_all(manifest.parent().expect("manifest directory"))
                    .expect("manifest directory");
                std::fs::write(
                    manifest,
                    serde_json::json!({
                        "schemaVersion": 1,
                        "appId": "tool",
                        "installRoot": self.install_base_dir.join("tool"),
                        "files": ["bin/tool"]
                    })
                    .to_string(),
                )
                .expect("ownership manifest");
            }
            Ok(String::new())
        }
    }

    fn terminal_lifecycle_definition() -> ManagedAppDefinition {
        let mut app = definition("tool");
        app.launcher.command = Some("bin/tool".to_string());
        app.recipes = vec![InstallRecipe::Archive {
            platforms: vec![
                FinalComputerPlatform::Linux,
                FinalComputerPlatform::Darwin,
                FinalComputerPlatform::Win32,
                FinalComputerPlatform::Freebsd,
                FinalComputerPlatform::Openbsd,
                FinalComputerPlatform::Aix,
                FinalComputerPlatform::Sunos,
            ],
            arches: None,
            privilege: Some(controlled_instance_protocol::AppInstallPrivilege::User),
            url: "https://example.invalid/tool.tar.gz".to_string(),
            sha256: "0".repeat(64),
            format: "tar.gz".to_string(),
            install_root: "tool".to_string(),
        }];
        app
    }

    fn terminal_lifecycle_fixture() -> Value {
        serde_json::from_str(include_str!(
            "../../instance/tests/fixtures/app-management-terminal-parity.json"
        ))
        .expect("Node terminal fixture")
    }

    async fn observe_terminal_lifecycle(name: &'static str) -> Value {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let state_dir = temporary.path().join("state");
        let install_base_dir = temporary.path().join("apps");
        let app = terminal_lifecycle_definition();
        let order = Arc::new(Mutex::new(Vec::new()));
        let publish_order = order.clone();
        let executions = Arc::new(AtomicUsize::new(0));
        let event_states = Arc::new(Mutex::new(Vec::new()));
        let published_states = event_states.clone();
        let warnings = Arc::new(Mutex::new(Vec::new()));
        let published_warnings = warnings.clone();
        let manager = AppManagementManager::with_parts(
            state_dir.clone(),
            install_base_dir.clone(),
            Arc::new(move || vec![app.clone()]),
            Arc::new(Vec::new),
            Arc::new(move |event| {
                let Some(job) = event.job else {
                    return;
                };
                let state = serde_json::to_value(job.state).expect("job state");
                let state = state.as_str().expect("state string").to_string();
                publish_order.lock().unwrap().push(format!("event:{state}"));
                if !job.state.is_active() {
                    published_states.lock().unwrap().push(state.clone());
                    publish_order
                        .lock()
                        .unwrap()
                        .push(format!("notify:{state}"));
                }
            }),
            Arc::new(move |message| {
                published_warnings.lock().unwrap().push(message.to_string());
            }),
            Arc::new(|_| {}),
            None,
        )
        .with_package_lifecycles({
            let order = order.clone();
            move |_| {
                Some(Arc::new(TerminalLifecycle {
                    name: name.to_string(),
                    order: order.clone(),
                }) as Arc<dyn AppPackageLifecycle>)
            }
        });
        let mut manager = manager;
        manager.executor = Arc::new(TerminalRecipeRunner {
            state_dir: state_dir.clone(),
            install_base_dir: install_base_dir.clone(),
            order: order.clone(),
            executions: executions.clone(),
        });
        let queued = manager
            .request(
                "tool",
                AppManagementOperation::Install,
                AppManagementOperationRequest::default(),
            )
            .await
            .expect("terminal lifecycle request");
        let terminal = wait_for_terminal(&manager, &queued.id).await;
        let reopen_app = terminal_lifecycle_definition();
        let reopened = AppManagementManager::with_parts(
            state_dir,
            install_base_dir,
            Arc::new(move || vec![reopen_app.clone()]),
            Arc::new(Vec::new),
            Arc::new(|_| {}),
            Arc::new(|_| {}),
            Arc::new(|_| {}),
            None,
        );
        reopened.refresh_snapshot(false).await;
        let reopened_job = job_projection(&reopened.get_job(&queued.id).expect("reopened job"));
        let reopened_app = app_projection_complete(&reopened);
        let job_value = job_projection(&terminal);
        let app_value = app_projection_complete(&manager);
        let order_value = order.lock().unwrap().clone();
        let event_states_value = event_states.lock().unwrap().clone();
        let executions_value = executions.load(Ordering::SeqCst);
        let warnings_value = warnings.lock().unwrap().clone();
        let reopened_value = json!({
            "job": reopened_job,
            "app": reopened_app,
        });
        json!({
            "name": name,
            "job": job_value,
            "app": app_value,
            "order": order_value,
            "eventStates": event_states_value,
            "executions": executions_value,
            "warnings": warnings_value,
            "reopened": reopened_value,
        })
    }

    #[tokio::test]
    async fn terminal_lifecycle_matches_node_fixture() {
        let fixture = terminal_lifecycle_fixture();
        for scenario in fixture["scenarios"].as_array().expect("scenarios") {
            let name = scenario["name"].as_str().expect("scenario name");
            let actual = observe_terminal_lifecycle(match name {
                "success" => "success",
                "drain-failure" => "drain-failure",
                "cleanup-failure" => "cleanup-failure",
                "rollback-failure" => "rollback-failure",
                other => panic!("unknown scenario {other}"),
            })
            .await;
            assert_eq!(actual, scenario["expected"], "{name}");
        }
    }

    async fn wait_for_terminal(manager: &AppManagementManager, job_id: &str) -> AppManagementJob {
        for _ in 0..500 {
            let job = manager.get_job(job_id).expect("job");
            if !job.state.is_active() {
                return job;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("job {job_id} did not reach a terminal state");
    }

    fn job_projection(job: &AppManagementJob) -> Value {
        serde_json::json!({
            "operation": job.operation,
            "state": job.state,
            "phase": job.phase,
            "hasStartedAt": job.started_at.is_some(),
            "hasFinishedAt": job.finished_at.is_some(),
            "error": job.error,
        })
    }

    fn app_projection(manager: &AppManagementManager) -> Value {
        let app = manager.snapshot().apps.into_iter().next().expect("app");
        serde_json::json!({
            "state": app.state,
            "managementSource": app.management_source,
            "canInstall": app.can_install,
            "canUninstall": app.can_uninstall,
            "canUpdate": app.can_update.unwrap_or(false),
            "installReason": app.install_reason.map(|reason| reason.code),
            "updateReason": app.update_reason.map(|reason| reason.code),
        })
    }

    fn app_projection_complete(manager: &AppManagementManager) -> Value {
        let app = manager.snapshot().apps.into_iter().next().expect("app");
        serde_json::json!({
            "state": app.state,
            "managementSource": app.management_source,
            "canInstall": app.can_install,
            "canUninstall": app.can_uninstall,
            "canUpdate": app.can_update.unwrap_or(false),
            "installReason": app.install_reason.map(|reason| reason.code),
            "uninstallReason": app.uninstall_reason.map(|reason| reason.code),
            "updateReason": app.update_reason.map(|reason| reason.code),
        })
    }

    fn archive_manifest_projection(state_dir: &Path) -> Value {
        let path = state_dir.join("manifests/tool.json");
        let Ok(raw) = std::fs::read_to_string(path) else {
            return Value::Null;
        };
        let manifest: Value = serde_json::from_str(&raw).expect("archive manifest");
        serde_json::json!({
            "schemaVersion": manifest["schemaVersion"],
            "appId": manifest["appId"],
            "files": manifest["files"],
        })
    }

    #[cfg(unix)]
    fn archive_tree(root: &Path) -> Value {
        use std::os::unix::fs::PermissionsExt;

        fn visit(root: &Path, current: &Path, files: &mut Vec<Value>) {
            let mut entries = std::fs::read_dir(current)
                .expect("archive directory")
                .collect::<Result<Vec<_>, _>>()
                .expect("archive entries");
            entries.sort_by_key(|entry| entry.file_name());
            for entry in entries {
                let absolute = entry.path();
                let relative = absolute
                    .strip_prefix(root)
                    .expect("relative archive path")
                    .to_string_lossy()
                    .replace('\\', "/");
                let metadata = std::fs::symlink_metadata(&absolute).expect("archive metadata");
                if metadata.is_dir() {
                    visit(root, &absolute, files);
                } else if metadata.is_file() {
                    files.push(serde_json::json!({
                        "path": relative,
                        "contents": std::fs::read_to_string(&absolute).expect("archive contents"),
                        "executable": metadata.permissions().mode() & 0o111 != 0,
                    }));
                } else {
                    files.push(serde_json::json!({
                        "path": relative,
                        "kind": if metadata.file_type().is_symlink() { "other:symlink" } else { "other:unknown" },
                        "executable": false,
                    }));
                }
            }
        }

        if !root.exists() {
            return serde_json::json!([]);
        }
        let mut files = Vec::new();
        visit(root, root, &mut files);
        files.sort_by(|left, right| {
            left["path"]
                .as_str()
                .unwrap_or_default()
                .cmp(right["path"].as_str().unwrap_or_default())
        });
        Value::Array(files)
    }

    fn archive_lifecycle_definition(
        artifact: &[u8],
        capabilities: &FinalComputerCapabilities,
    ) -> ManagedAppDefinition {
        use sha2::{Digest, Sha256};

        let mut app = definition("tool");
        app.launcher.command = Some("bin/tool".to_string());
        app.recipes = vec![InstallRecipe::Archive {
            platforms: vec![capabilities.platform],
            arches: Some(vec![capabilities.arch]),
            privilege: Some(controlled_instance_protocol::AppInstallPrivilege::User),
            url: "https://fixtures.invalid/tool.tar.gz".to_string(),
            sha256: hex::encode(Sha256::digest(artifact)),
            format: "tar.gz".to_string(),
            install_root: "tool".to_string(),
        }];
        app
    }

    struct ArchiveFixtureRunner {
        install_base_dir: PathBuf,
        state_dir: PathBuf,
        artifact: Arc<Mutex<Vec<u8>>>,
    }

    #[async_trait::async_trait]
    impl AppRecipeRunner for ArchiveFixtureRunner {
        async fn execute_with_policy(
            &self,
            operation: AppManagementOperation,
            recipe: &InstallRecipe,
            context: &AppRecipeExecutionContext,
            frozen_policy: Option<&AppInstallExecutionPolicy>,
        ) -> Result<String, AppRecipeExecutionError> {
            let executor = AppRecipeExecutor::new(&self.install_base_dir, &self.state_dir)
                .with_archive_fixture(self.artifact.lock().expect("archive fixture").clone());
            executor
                .execute_with_policy(operation, recipe, context, frozen_policy)
                .await
        }
    }

    fn archive_lifecycle_manager(
        state_dir: &Path,
        install_base_dir: &Path,
        capabilities: FinalComputerCapabilities,
        selected: Arc<Mutex<Vec<u8>>>,
        device: Arc<Mutex<Vec<u8>>>,
        event_states: Option<Arc<Mutex<Vec<String>>>>,
    ) -> AppManagementManager {
        let definitions = {
            let selected = selected.clone();
            let capabilities = capabilities.clone();
            Arc::new(move || {
                vec![archive_lifecycle_definition(
                    &selected.lock().expect("selected archive"),
                    &capabilities,
                )]
            })
        };
        let published = event_states;
        let mut manager = AppManagementManager::with_parts(
            state_dir.to_path_buf(),
            install_base_dir.to_path_buf(),
            definitions,
            Arc::new(Vec::new),
            Arc::new(move |event| {
                if let (Some(states), Some(job)) = (&published, event.job) {
                    let state = serde_json::to_value(job.state).expect("job state");
                    states
                        .lock()
                        .expect("event states")
                        .push(state.as_str().expect("state string").to_string());
                }
            }),
            Arc::new(|_| {}),
            Arc::new(|_| {}),
            None,
        );
        manager.executor = Arc::new(ArchiveFixtureRunner {
            install_base_dir: install_base_dir.to_path_buf(),
            state_dir: state_dir.to_path_buf(),
            artifact: device,
        });
        manager
    }

    #[cfg(unix)]
    async fn archive_lifecycle_step(
        manager: &AppManagementManager,
        state_dir: &Path,
        install_root: &Path,
        name: &str,
        operation: AppManagementOperation,
        job_ids: &mut Vec<String>,
    ) -> Value {
        let queued = manager
            .request("tool", operation, AppManagementOperationRequest::default())
            .await
            .expect("archive lifecycle request");
        let terminal = wait_for_terminal(manager, &queued.id).await;
        job_ids.push(terminal.id.clone());
        serde_json::json!({
            "name": name,
            "job": job_projection(&terminal),
            "app": app_projection_complete(manager),
            "tree": archive_tree(install_root),
            "manifest": archive_manifest_projection(state_dir),
        })
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn postcondition_failure_then_retry_matches_node_fixture() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let state_dir = temporary.path().join("state");
        let install_base_dir = temporary.path().join("apps");
        let install_root = install_base_dir.join("tool");
        let launcher = install_root.join("bin/tool");
        let manifest = state_dir.join("manifests/tool.json");
        let mut app = definition("tool");
        app.launcher.command = Some("bin/tool".to_string());
        app.recipes = vec![InstallRecipe::Archive {
            platforms: vec![
                FinalComputerPlatform::Linux,
                FinalComputerPlatform::Darwin,
                FinalComputerPlatform::Win32,
                FinalComputerPlatform::Freebsd,
                FinalComputerPlatform::Openbsd,
                FinalComputerPlatform::Aix,
                FinalComputerPlatform::Sunos,
            ],
            arches: None,
            privilege: Some(controlled_instance_protocol::AppInstallPrivilege::User),
            url: "https://example.invalid/tool.tar.gz".to_string(),
            sha256: "0".repeat(64),
            format: "tar.gz".to_string(),
            install_root: "tool".to_string(),
        }];
        let executions = Arc::new(AtomicUsize::new(0));
        let event_states = Arc::new(Mutex::new(Vec::new()));
        let published = event_states.clone();
        let mut manager = AppManagementManager::with_parts(
            state_dir.clone(),
            install_base_dir,
            Arc::new(move || vec![app.clone()]),
            Arc::new(Vec::new),
            Arc::new(move |event| {
                if let Some(job) = event.job {
                    let state = serde_json::to_value(job.state).expect("job state");
                    published
                        .lock()
                        .expect("event states")
                        .push(state.as_str().expect("state string").to_string());
                }
            }),
            Arc::new(|_| {}),
            Arc::new(|_| {}),
            None,
        );
        manager.executor = Arc::new(RetryRecipeRunner {
            executions: executions.clone(),
            install_root: install_root.clone(),
            state_dir,
        });

        let first = manager
            .request(
                "tool",
                AppManagementOperation::Install,
                AppManagementOperationRequest::default(),
            )
            .await
            .expect("first request");
        let first = wait_for_terminal(&manager, &first.id).await;
        let first_step = serde_json::json!({
            "name": "first-install",
            "job": job_projection(&first),
            "app": app_projection(&manager),
            "executions": executions.load(Ordering::SeqCst),
            "launcherExists": launcher.exists(),
            "manifestExists": manifest.exists(),
        });

        let second = manager
            .request(
                "tool",
                AppManagementOperation::Install,
                AppManagementOperationRequest::default(),
            )
            .await
            .expect("retry request");
        let second = wait_for_terminal(&manager, &second.id).await;
        assert_ne!(first.id, second.id);
        let actual = serde_json::json!({
            "scenario": "postcondition-failure-then-retry",
            "steps": [
                first_step,
                {
                    "name": "retry-install",
                    "job": job_projection(&second),
                    "app": app_projection(&manager),
                    "executions": executions.load(Ordering::SeqCst),
                    "launcherExists": launcher.exists(),
                    "manifestExists": manifest.exists(),
                }
            ],
            "jobIdsDiffer": true,
            "eventStates": *event_states.lock().expect("event states"),
        });
        let expected: Value = serde_json::from_str(
            &std::fs::read_to_string(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../instance/tests/fixtures/app-management-retry-parity.json"
            ))
            .expect("fixture"),
        )
        .expect("fixture json");
        assert_eq!(actual, expected);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn update_failure_then_retry_matches_node_fixture() {
        use std::os::unix::fs::PermissionsExt;

        let temporary = tempfile::tempdir().expect("temporary directory");
        let state_dir = temporary.path().join("state");
        let install_base_dir = temporary.path().join("apps");
        let install_root = install_base_dir.join("tool");
        let launcher = install_root.join("bin/tool");
        let manifest = state_dir.join("manifests/tool.json");
        std::fs::create_dir_all(launcher.parent().expect("launcher directory"))
            .expect("launcher directory");
        std::fs::create_dir_all(manifest.parent().expect("manifest directory"))
            .expect("manifest directory");
        std::fs::write(&launcher, "#!/bin/sh\necho 1.0.0\n").expect("launcher");
        std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o700))
            .expect("launcher permissions");
        std::fs::write(
            &manifest,
            serde_json::json!({
                "schemaVersion": 1,
                "appId": "tool",
                "installRoot": install_root,
                "files": ["bin/tool"]
            })
            .to_string(),
        )
        .expect("ownership manifest");
        let mut app = definition("tool");
        app.launcher.command = Some("bin/tool".to_string());
        app.recipes = vec![InstallRecipe::Archive {
            platforms: vec![
                FinalComputerPlatform::Linux,
                FinalComputerPlatform::Darwin,
                FinalComputerPlatform::Win32,
                FinalComputerPlatform::Freebsd,
                FinalComputerPlatform::Openbsd,
                FinalComputerPlatform::Aix,
                FinalComputerPlatform::Sunos,
            ],
            arches: None,
            privilege: Some(controlled_instance_protocol::AppInstallPrivilege::User),
            url: "https://example.invalid/tool.tar.gz".to_string(),
            sha256: "0".repeat(64),
            format: "tar.gz".to_string(),
            install_root: "tool".to_string(),
        }];
        let executions = Arc::new(AtomicUsize::new(0));
        let event_states = Arc::new(Mutex::new(Vec::new()));
        let published = event_states.clone();
        let mut manager = AppManagementManager::with_parts(
            state_dir,
            install_base_dir,
            Arc::new(move || vec![app.clone()]),
            Arc::new(Vec::new),
            Arc::new(move |event| {
                if let Some(job) = event.job {
                    let state = serde_json::to_value(job.state).expect("job state");
                    published
                        .lock()
                        .expect("event states")
                        .push(state.as_str().expect("state string").to_string());
                }
            }),
            Arc::new(|_| {}),
            Arc::new(|_| {}),
            None,
        );
        manager.executor = Arc::new(UpdateRetryRecipeRunner {
            executions: executions.clone(),
            launcher: launcher.clone(),
        });

        manager.refresh_snapshot(false).await;
        let discovery: Value = serde_json::from_str(include_str!(
            "../../instance/tests/fixtures/app-update-discovery-parity.json"
        ))
        .expect("discovery fixture");
        let probes = Arc::new(AtomicUsize::new(0));
        let gate = Arc::new(tokio::sync::Semaphore::new(0));
        let candidate = discovery["candidate"].clone();
        let source_error = discovery["sourceError"]["reason"]
            .as_str()
            .unwrap()
            .to_string();
        manager.update_checker = Arc::new(AppUpdateChecker::new().with_fixture({
            let probes = probes.clone();
            let gate = gate.clone();
            move || {
                let index = probes.fetch_add(1, Ordering::SeqCst);
                let gate = gate.clone();
                let candidate = candidate.clone();
                let source_error = source_error.clone();
                async move {
                    let permit = gate.acquire().await.unwrap();
                    permit.forget();
                    if index == 2 {
                        let mut result = AppUpdateCheckResult::new(
                            controlled_instance_protocol::ManagedAppUpdateStatus::Unknown,
                        );
                        result.reason = Some(source_error);
                        result
                    } else {
                        let mut result = AppUpdateCheckResult::new(
                            controlled_instance_protocol::ManagedAppUpdateStatus::UpdateAvailable,
                        );
                        result.installed_version =
                            candidate["installedVersion"].as_str().map(str::to_owned);
                        result.latest_version =
                            candidate["latestVersion"].as_str().map(str::to_owned);
                        result
                    }
                }
            }
        }));
        let concurrent = async {
            tokio::join!(
                manager.check_managed_app_updates(),
                manager.check_ready_app_for_update("tool")
            )
        };
        let release_concurrent = async {
            while probes.load(Ordering::SeqCst) == 0 {
                tokio::task::yield_now().await;
            }
            assert_eq!(
                probes.load(Ordering::SeqCst),
                discovery["concurrentProbes"].as_u64().unwrap() as usize
            );
            gate.add_permits(1);
        };
        let (((), check), ()) = tokio::join!(concurrent, release_concurrent);
        assert_eq!(
            serde_json::to_value(check.unwrap().status).unwrap(),
            discovery["candidate"]["status"]
        );
        assert_eq!(
            manager.snapshot().apps[0].update_check.is_some(),
            discovery["candidatePublished"].as_bool().unwrap()
        );

        let invalidate = async {
            while probes.load(Ordering::SeqCst) < 2 {
                tokio::task::yield_now().await;
            }
            manager.refresh_update_sources();
            assert_eq!(
                manager.snapshot().apps[0].update_check.is_none(),
                discovery["invalidatedOnSourceChange"].as_bool().unwrap()
            );
            gate.add_permits(1);
        };
        let (stale, ()) = tokio::join!(manager.check_ready_app_for_update("tool"), invalidate);
        assert_eq!(
            stale.err().unwrap().code,
            discovery["staleCode"].as_str().unwrap()
        );
        gate.add_permits(1);
        let failed_check = manager
            .check_ready_app_for_update("tool")
            .await
            .expect("published source failure");
        assert_eq!(
            failed_check.reason.as_deref(),
            discovery["sourceError"]["reason"].as_str()
        );

        let initial = serde_json::json!({
            "app": app_projection(&manager),
            "launcherContents": std::fs::read_to_string(&launcher).expect("initial launcher"),
        });
        let first = manager
            .request(
                "tool",
                AppManagementOperation::Update,
                AppManagementOperationRequest::default(),
            )
            .await
            .expect("first update");
        let first = wait_for_terminal(&manager, &first.id).await;
        assert_eq!(
            manager.snapshot().apps[0].update_check.is_none(),
            discovery["invalidatedAtTerminal"].as_bool().unwrap()
        );
        let first_step = serde_json::json!({
            "name": "first-update",
            "job": job_projection(&first),
            "app": app_projection(&manager),
            "executions": executions.load(Ordering::SeqCst),
            "launcherContents": std::fs::read_to_string(&launcher).expect("failed launcher"),
            "manifestExists": manifest.exists(),
        });
        let second = manager
            .request(
                "tool",
                AppManagementOperation::Update,
                AppManagementOperationRequest::default(),
            )
            .await
            .expect("retry update");
        let second = wait_for_terminal(&manager, &second.id).await;
        assert_ne!(first.id, second.id);
        let actual = serde_json::json!({
            "scenario": "update-failure-then-retry",
            "initial": initial,
            "steps": [
                first_step,
                {
                    "name": "retry-update",
                    "job": job_projection(&second),
                    "app": app_projection(&manager),
                    "executions": executions.load(Ordering::SeqCst),
                    "launcherContents": std::fs::read_to_string(&launcher).expect("updated launcher"),
                    "manifestExists": manifest.exists(),
                }
            ],
            "jobIdsDiffer": true,
            "eventStates": *event_states.lock().expect("event states"),
        });
        let expected: Value = serde_json::from_str(
            &std::fs::read_to_string(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../instance/tests/fixtures/app-management-update-retry-parity.json"
            ))
            .expect("fixture"),
        )
        .expect("fixture json");
        assert_eq!(actual, expected);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn archive_install_update_failure_uninstall_reinstall_matches_node_fixture() {
        use base64::{engine::general_purpose::STANDARD, Engine as _};

        let fixture: Value = serde_json::from_str(include_str!(
            "../../instance/tests/fixtures/archive-lifecycle-parity.json"
        ))
        .expect("archive lifecycle fixture");
        let first = STANDARD
            .decode(fixture["artifacts"]["v1"].as_str().expect("v1 artifact"))
            .expect("v1 archive");
        let next = STANDARD
            .decode(fixture["artifacts"]["v2"].as_str().expect("v2 artifact"))
            .expect("v2 archive");
        let temporary = tempfile::tempdir().expect("temporary directory");
        let state_dir = temporary.path().join("state");
        let install_base_dir = temporary.path().join("apps");
        let install_root = install_base_dir.join("tool");
        let selected = Arc::new(Mutex::new(first.clone()));
        let device = Arc::new(Mutex::new(first.clone()));
        let event_states = Arc::new(Mutex::new(Vec::new()));
        let capabilities = crate::detect_final_computer_capabilities_sync();
        let manager = archive_lifecycle_manager(
            &state_dir,
            &install_base_dir,
            capabilities,
            selected.clone(),
            device.clone(),
            Some(event_states.clone()),
        );
        manager.refresh_snapshot(false).await;
        let mut job_ids = Vec::new();
        let mut steps = vec![
            archive_lifecycle_step(
                &manager,
                &state_dir,
                &install_root,
                "install-v1",
                AppManagementOperation::Install,
                &mut job_ids,
            )
            .await,
        ];

        std::fs::write(install_root.join("user-config.json"), "{}\n").expect("user config");
        *device.lock().expect("device archive") = next.clone();
        steps.push(
            archive_lifecycle_step(
                &manager,
                &state_dir,
                &install_root,
                "failed-update-to-v2",
                AppManagementOperation::Update,
                &mut job_ids,
            )
            .await,
        );
        *device.lock().expect("device archive") = first.clone();
        steps.push(
            archive_lifecycle_step(
                &manager,
                &state_dir,
                &install_root,
                "uninstall-v1",
                AppManagementOperation::Uninstall,
                &mut job_ids,
            )
            .await,
        );
        *selected.lock().expect("selected archive") = next.clone();
        *device.lock().expect("device archive") = next.clone();
        steps.push(
            archive_lifecycle_step(
                &manager,
                &state_dir,
                &install_root,
                "reinstall-v2",
                AppManagementOperation::Install,
                &mut job_ids,
            )
            .await,
        );

        let restarted = archive_lifecycle_manager(
            &state_dir,
            &install_base_dir,
            crate::detect_final_computer_capabilities_sync(),
            selected,
            device,
            None,
        );
        restarted.refresh_snapshot(false).await;
        let mut recent_jobs = restarted
            .snapshot()
            .recent_jobs
            .into_iter()
            .map(|job| {
                serde_json::json!({
                    "operation": job.operation,
                    "state": job.state,
                    "phase": job.phase,
                    "error": job.error.map(|error| error.code),
                })
            })
            .collect::<Vec<_>>();
        recent_jobs.sort_by_key(|job| {
            format!(
                "{}:{}:{}:{}",
                job["operation"].as_str().unwrap_or_default(),
                job["state"].as_str().unwrap_or_default(),
                job["phase"].as_str().unwrap_or_default(),
                job["error"].as_str().unwrap_or_default(),
            )
        });
        let job_ids_distinct = job_ids
            .iter()
            .collect::<std::collections::BTreeSet<_>>()
            .len()
            == job_ids.len();
        let event_states = event_states.lock().expect("event states").clone();
        let actual = serde_json::json!({
            "scenario": "archive-install-update-failure-uninstall-reinstall",
            "artifacts": {
                "v1": STANDARD.encode(&first),
                "v2": STANDARD.encode(&next),
            },
            "steps": steps,
            "jobIdsDistinct": job_ids_distinct,
            "eventStates": event_states,
            "restart": {
                "app": app_projection_complete(&restarted),
                "tree": archive_tree(&install_root),
                "manifest": archive_manifest_projection(&state_dir),
                "recentJobs": recent_jobs,
            },
        });
        let persisted: Value = serde_json::from_str(
            &std::fs::read_to_string(state_dir.join("manifests/tool.json"))
                .expect("restarted ownership manifest"),
        )
        .expect("restarted manifest JSON");
        assert_eq!(
            persisted["installRoot"],
            serde_json::json!(install_root.to_string_lossy())
        );
        assert_eq!(actual, fixture);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn archive_uninstall_queue_runs_drain_and_clear_before_terminal_and_preserves_user_files()
    {
        use std::os::unix::fs::PermissionsExt;
        struct Lifecycle {
            root: PathBuf,
            phases: Arc<Mutex<Vec<&'static str>>>,
        }
        #[async_trait::async_trait]
        impl AppPackageLifecycle for Lifecycle {
            async fn before_change(
                &self,
                _: AppManagementOperation,
            ) -> Result<(), AppRecipeExecutionError> {
                assert!(self.root.join("bin/tool").exists());
                self.phases.lock().unwrap().push("drained");
                Ok(())
            }
            async fn changed(
                &self,
                _: AppManagementOperation,
                succeeded: bool,
            ) -> Result<(), AppRecipeExecutionError> {
                if succeeded {
                    assert!(!self.root.join("bin/tool").exists());
                }
                self.phases.lock().unwrap().push("cleared");
                Ok(())
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state");
        let base = dir.path().join("apps");
        let root = base.join("tool");
        std::fs::create_dir_all(root.join("bin")).unwrap();
        std::fs::create_dir_all(state.join("manifests")).unwrap();
        std::fs::write(root.join("bin/tool"), "#!/bin/sh\necho 1\n").unwrap();
        std::fs::set_permissions(
            root.join("bin/tool"),
            std::fs::Permissions::from_mode(0o700),
        )
        .unwrap();
        std::fs::write(root.join("user"), "preserved").unwrap();
        std::fs::write(
            state.join("manifests/tool.json"),
            serde_json::json!({
                "schemaVersion":1,"appId":"tool","installRoot":root,"files":["bin/tool"]
            })
            .to_string(),
        )
        .unwrap();
        let mut app = definition("tool");
        app.launcher.command = Some("bin/tool".into());
        app.detection = vec![crate::ManagedAppDetectionRule::LauncherExecutable {
            version_args: vec!["--version".into()],
        }];
        let capabilities = detect_final_computer_capabilities_sync();
        app.recipes = vec![InstallRecipe::ArchiveOwnership {
            platforms: vec![capabilities.platform],
            arches: Some(vec![capabilities.arch]),
            privilege: Some(controlled_instance_protocol::AppInstallPrivilege::User),
            install_root: "tool".into(),
        }];
        let phases = Arc::new(Mutex::new(Vec::new()));
        let published = phases.clone();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let hook: Arc<dyn AppPackageLifecycle> = Arc::new(Lifecycle {
            root: root.clone(),
            phases: phases.clone(),
        });
        let manager = AppManagementManager::with_parts(
            state.clone(),
            base,
            Arc::new(move || vec![app.clone()]),
            Arc::new(Vec::new),
            Arc::new(move |event| {
                if let Some(job) = event.job {
                    if !matches!(
                        job.state,
                        AppManagementJobState::Queued | AppManagementJobState::Running
                    ) {
                        assert_eq!(*published.lock().unwrap(), vec!["drained", "cleared"]);
                        let _ = tx.send(job);
                    }
                }
            }),
            Arc::new(|_| {}),
            Arc::new(|_| {}),
            None,
        )
        .with_package_lifecycles(move |_| Some(hook.clone()));
        let snapshot = manager.refresh_snapshot(false).await;
        assert!(snapshot.apps[0].can_uninstall);
        assert_eq!(snapshot.apps[0].can_update, Some(false));
        manager
            .request(
                "tool",
                AppManagementOperation::Uninstall,
                AppManagementOperationRequest::default(),
            )
            .await
            .unwrap();
        let job = tokio::time::timeout(std::time::Duration::from_secs(10), rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            job.state,
            AppManagementJobState::Succeeded,
            "{:?}",
            job.error
        );
        assert!(!state.join("manifests/tool.json").exists());
        assert_eq!(
            std::fs::read_to_string(root.join("user")).unwrap(),
            "preserved"
        );
    }
    #[test]
    fn logs_are_bounded_and_escape_sequences_are_removed() {
        let mut job = AppManagementJob {
            id: "appjob_0000000000000".to_string(),
            request_id: None,
            target_version: None,
            install_source_revision: None,
            app_id: "terminal-tty".to_string(),
            operation: AppManagementOperation::Install,
            state: AppManagementJobState::Running,
            phase: None,
            progress: None,
            command: None,
            log_tail: None,
            log_truncated: None,
            error: None,
            requested_at: now(),
            started_at: None,
            finished_at: None,
            updated_at: now(),
        };
        append_job_log(&mut job, "\u{1b}[31mred\u{1b}[0m\rnext");
        assert_eq!(job.log_tail.as_deref(), Some("red\nnext"));
        append_job_log(&mut job, &"x".repeat(JOB_LOG_LIMIT + 10));
        assert_eq!(
            job.log_tail.as_ref().map(|value| value.chars().count()),
            Some(JOB_LOG_LIMIT)
        );
        assert_eq!(job.log_truncated, Some(true));
    }

    #[test]
    fn no_builtin_definition_is_treated_as_bundled_by_accident() {
        let _ = definition("test");
        let definitions = builtin_managed_app_definitions();
        assert!(definitions.iter().any(|definition| {
            definition.launcher.id == "terminal-tty"
                && matches!(
                    definition.recipes.first(),
                    Some(InstallRecipe::Bundled { .. })
                )
        }));
    }

    #[test]
    fn hidden_builtin_apps_are_omitted_from_management_snapshots() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let claude = crate::find_builtin_managed_app("claude").expect("claude");
        let manager = AppManagementManager::with_parts(
            temporary.path().join("state"),
            temporary.path().join("apps"),
            Arc::new(move || vec![claude.clone()]),
            Arc::new(Vec::new),
            Arc::new(|_| {}),
            Arc::new(|_| {}),
            Arc::new(|_| {}),
            None,
        );

        assert!(manager.snapshot().apps.is_empty());
    }

    #[test]
    fn request_ids_use_the_node_trimmed_wire_contract() {
        assert_eq!(
            normalize_request_id("  Install-1.v2:retry  ").expect("valid request id"),
            "Install-1.v2:retry"
        );
        for invalid in ["", " ", "-leading", "contains space", &"a".repeat(121)] {
            let error = normalize_request_id(invalid).expect_err("invalid request id");
            assert_eq!(error.code, "app_management_input_invalid");
        }
    }

    #[test]
    fn job_store_sanitizes_each_entry_and_keeps_valid_jobs() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let valid = serde_json::json!({
            "id": "appjob_valid_00000000000",
            "appId": "terminal-tty",
            "operation": "install",
            "state": "running",
            "progress": { "current": 50, "total": 100, "unit": "bytes" },
            "requestedAt": "2026-11-03T00:00:00.000Z",
            "updatedAt": "2026-11-03T00:00:01.000Z"
        });
        let unknown_field = serde_json::json!({
            "id": "appjob_unknown_00000000",
            "appId": "terminal-tty",
            "operation": "install",
            "state": "queued",
            "requestedAt": "2026-11-03T00:00:00.000Z",
            "updatedAt": "2026-11-03T00:00:00.000Z",
            "ignoredField": true
        });
        let invalid = serde_json::json!({
            "id": "appjob_invalid_00000000",
            "appId": "terminal-tty",
            "operation": "install",
            "state": "finished",
            "requestedAt": "2026-11-03T00:00:00.000Z",
            "updatedAt": "2026-11-03T00:00:00.000Z"
        });
        std::fs::write(
            jobs_path(temporary.path()),
            serde_json::to_vec(&serde_json::json!({
                "schemaVersion": 2,
                "ignoredTopLevelField": true,
                "jobs": [valid, unknown_field, invalid, 7]
            }))
            .expect("jobs json"),
        )
        .expect("jobs file");
        let warnings = Arc::new(Mutex::new(Vec::new()));
        let collected = warnings.clone();
        let warn: Warning = Arc::new(move |message| {
            collected
                .lock()
                .expect("warnings")
                .push(message.to_string());
        });

        let jobs = load_jobs(temporary.path(), &warn);

        assert_eq!(
            jobs.keys().cloned().collect::<Vec<_>>(),
            vec![
                "appjob_unknown_00000000".to_string(),
                "appjob_valid_00000000000".to_string()
            ]
        );
        assert!(jobs["appjob_valid_00000000000"].progress.is_none());
        let warnings = warnings.lock().expect("warnings").join("\n");
        assert!(warnings.contains("unknown top-level fields"));
        assert!(warnings.contains("appjob_unknown_00000000 contains unknown fields"));
        assert!(warnings.contains("appjob_invalid_00000000 is invalid"));
        assert!(warnings.contains("An invalid app management job was ignored."));
    }

    #[tokio::test]
    async fn published_snapshots_increment_before_projection() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let events = Arc::new(Mutex::new(Vec::new()));
        let published = events.clone();
        let manager = AppManagementManager::with_parts(
            temporary.path().join("state"),
            temporary.path().join("apps"),
            Arc::new(|| vec![definition("test")]),
            Arc::new(Vec::new),
            Arc::new(move |event| published.lock().expect("events").push(event)),
            Arc::new(|_| {}),
            Arc::new(|_| {}),
            None,
        );

        let event = manager.publish_snapshot();
        assert_eq!(event.sequence, 1);
        assert_eq!(
            event.snapshot.as_ref().map(|snapshot| snapshot.sequence),
            Some(1)
        );
        assert_eq!(events.lock().expect("events").len(), 1);
    }

    #[tokio::test]
    async fn codex_rejects_out_of_range_targets_before_creating_a_job() {
        let temporary = tempfile::tempdir().unwrap();
        let manager = AppManagementManager::new(
            temporary.path().join("state"),
            temporary.path().join("apps"),
            Vec::new,
            |_| {},
        );
        for version in ["0.163.0", "0.180.0"] {
            let input = AppManagementOperationRequest {
                request_id: None,
                target_version: Some(version.to_owned()),
            };
            let error = manager
                .request("codex", AppManagementOperation::Install, input)
                .await
                .unwrap_err();
            assert_eq!(error.code, "app_version_invalid");
        }
        assert!(manager.snapshot().recent_jobs.is_empty());
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[tokio::test]
    async fn version_selection_recovers_from_installed_manifest_and_blocks_implicit_updates() {
        use std::os::unix::fs::PermissionsExt;
        let temporary = tempfile::tempdir().unwrap();
        let install = temporary.path().join("apps");
        let root = install.join("node-package/gemini");
        let launcher = root.join("node_modules/.bin/gemini");
        std::fs::create_dir_all(launcher.parent().unwrap()).unwrap();
        std::fs::write(&launcher, "#!/bin/sh\necho 0.65.0\n").unwrap();
        std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o755)).unwrap();
        let manifest_path = root.join("managed-app.json");
        let mut manifest = json!({"appId":"gemini", "packages":{"@google/gemini-cli":"0.65.0"}});
        let manager =
            AppManagementManager::new(temporary.path().join("state"), &install, Vec::new, |_| {});
        manager.lock().capabilities.installers =
            vec![controlled_instance_protocol::AppInstaller::Npm];
        std::fs::write(&manifest_path, manifest.to_string()).unwrap();
        let app = |snapshot: AppManagementSnapshot| {
            snapshot
                .apps
                .into_iter()
                .find(|item| item.id == "gemini")
                .unwrap()
        };
        let legacy = app(manager.refresh_snapshot(false).await);
        assert_eq!(
            legacy.target_version.as_deref(),
            Some("latest"),
            "{legacy:?}, root={root:?}"
        );
        manifest["pinned"] = json!(true);
        std::fs::write(&manifest_path, manifest.to_string()).unwrap();
        let pinned = app(manager.snapshot());
        assert_eq!(pinned.target_version.as_deref(), Some("0.65.0"));
        assert_eq!(pinned.can_update, Some(false));
        assert!(pinned.update_check.is_none());
        assert_eq!(
            manager.check_for_update("gemini").await.unwrap_err().code,
            "app_operation_unavailable"
        );
        for (target_version, code) in [
            (None, "app_version_pinned"),
            (Some("0.64.9"), "app_version_invalid"),
        ] {
            let input = AppManagementOperationRequest {
                request_id: None,
                target_version: target_version.map(str::to_owned),
            };
            assert_eq!(
                manager
                    .request("gemini", AppManagementOperation::Update, input)
                    .await
                    .unwrap_err()
                    .code,
                code
            );
        }
        assert!(manager.snapshot().active_jobs.is_empty());
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn managed_node_package_snapshot_uses_private_runtime_environment() {
        use crate::install_environment::MANAGED_NODE_VERSION;
        use std::os::unix::fs::PermissionsExt;

        let temporary = tempfile::tempdir().expect("temporary directory");
        let data_dir = temporary.path().join("data");
        let state_dir = temporary.path().join("state");
        let install_base_dir = temporary.path().join("managed-apps");
        let node_root = data_dir
            .join("toolchains")
            .join("node")
            .join(format!("v{MANAGED_NODE_VERSION}"));
        let node_bin = node_root.join("bin");
        std::fs::create_dir_all(&node_bin).expect("private node bin");
        let node = node_bin.join("node");
        std::fs::write(&node, "#!/bin/sh\nprintf 'private-node 0.0.63\\n'\n")
            .expect("private node");
        std::fs::set_permissions(&node, std::fs::Permissions::from_mode(0o755))
            .expect("private node executable");
        let npm = node_bin.join("npm");
        std::fs::write(&npm, "#!/bin/sh\nprintf '10.0.0\\n'\n").expect("private npm");
        std::fs::set_permissions(&npm, std::fs::Permissions::from_mode(0o755))
            .expect("private npm executable");
        std::fs::write(
            data_dir
                .join("toolchains")
                .join("node")
                .join("current.json"),
            serde_json::json!({
                "version": MANAGED_NODE_VERSION,
                "root": node_root,
            })
            .to_string(),
        )
        .expect("toolchain manifest");
        let thctl_bin = install_base_dir
            .join("node-package")
            .join("thctl")
            .join("node_modules")
            .join(".bin");
        std::fs::create_dir_all(&thctl_bin).expect("thctl bin");
        let thctl = thctl_bin.join("thctl");
        std::fs::write(&thctl, "#!/usr/bin/env node\nconsole.log('host-node');\n")
            .expect("thctl launcher");
        std::fs::set_permissions(&thctl, std::fs::Permissions::from_mode(0o755))
            .expect("thctl executable");
        let install_environment = AppInstallEnvironmentManager::new(&data_dir, &state_dir);
        let manager = AppManagementManager::new_with_runtime_hook_and_install_environment(
            state_dir,
            install_base_dir,
            || Vec::new(),
            |_| {},
            |_| {},
            install_environment,
        );

        let snapshot = manager.snapshot();
        let thctl = snapshot
            .apps
            .iter()
            .find(|app| app.id == "thctl")
            .expect("thctl projection");

        assert_eq!(
            thctl.state,
            controlled_instance_protocol::ManagedAppState::Installed
        );
        assert_eq!(thctl.version.as_deref(), Some("private-node 0.0.63"));
    }
}

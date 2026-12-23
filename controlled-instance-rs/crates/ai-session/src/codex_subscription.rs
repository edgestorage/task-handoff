use crate::agent_subscription::{
    AgentSubscriptionAccountDetails, AgentSubscriptionAdapter, AgentSubscriptionLoginInteraction,
    AgentSubscriptionModel, AgentSubscriptionModelPage, AgentSubscriptionNotification,
    AgentSubscriptionState, AgentSubscriptionStatus, AgentSubscriptionUsage,
    AgentSubscriptionUsageWindow,
};
use crate::codex_app_server::CodexAppServerClient;
use crate::provider::{ProviderError, ProviderEvent};
use async_trait::async_trait;
use chrono::{DateTime, SecondsFormat, Utc};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::Value;
use std::collections::BTreeMap;
use std::{
    collections::VecDeque,
    future::Future,
    path::{Path, PathBuf},
    pin::Pin,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard, RwLock,
    },
    time::{Duration, Instant},
};
use tokio::{
    sync::{broadcast, mpsc, Mutex as AsyncMutex},
    task::AbortHandle,
};
use url::Url;

const ALLOWED_CHATGPT_HOSTS: [&str; 3] = ["chatgpt.com", "chat.openai.com", "chatgpt-staging.com"];
const ALLOWED_CHATGPT_SUFFIXES: [&str; 2] = [".chatgpt.com", ".chatgpt-staging.com"];
const MAX_TEXT_LENGTH: usize = 240;
const MAX_COMPLETIONS: usize = 32;
const MAX_CURSOR_LENGTH: usize = 4096;
const MAX_MODELS_PER_PAGE: usize = 5000;
const STORAGE_SETTLE: Duration = Duration::from_millis(40);

#[derive(Clone)]
struct PendingLogin {
    login_id: String,
    generation: u64,
}

struct AdapterState {
    generation: u64,
    last_client_generation: u64,
    refresh_sequence: u64,
    pending_login: Option<PendingLogin>,
    recent_login_completions: VecDeque<(String, bool)>,
    status: Option<AgentSubscriptionStatus>,
    status_generation: u64,
    usage: Option<AgentSubscriptionUsage>,
    observation_continuous: bool,
    storage_epoch: u64,
    storage_event_sequence: u64,
    verified_storage_epoch: u64,
    verified_storage_fingerprint: Option<String>,
    last_observed_storage_fingerprint: Option<String>,
    pending_login_storage_changed: bool,
    reload_required: bool,
    observation_gap: bool,
    native_adoption_window_until: Option<Instant>,
    own_native_mutation: bool,
    identity_confirmation_required: bool,
    confirmed_identity_generation: Option<u64>,
    last_verified_authenticated_fingerprint: Option<String>,
}

pub type SubscriptionGuard = Arc<dyn Fn() -> bool + Send + Sync>;
pub type AuthFilePathGuard = Arc<dyn Fn() -> Option<PathBuf> + Send + Sync>;
pub type ReloadProcess =
    Arc<dyn Fn() -> Pin<Box<dyn Future<Output = Result<(), ProviderError>> + Send>> + Send + Sync>;

struct StorageWatcherHandle {
    directory: PathBuf,
    task: AbortHandle,
}

struct AdapterInner {
    client: CodexAppServerClient,
    sender: broadcast::Sender<AgentSubscriptionNotification>,
    state: Mutex<AdapterState>,
    operation_lock: AsyncMutex<()>,
    disposed: AtomicBool,
    monitor_started: AtomicBool,
    monitor: Mutex<Option<AbortHandle>>,
    isolation_guard: RwLock<Option<SubscriptionGuard>>,
    official_provider_enabled_guard: RwLock<Option<SubscriptionGuard>>,
    auth_file_path_guard: RwLock<Option<AuthFilePathGuard>>,
    reload_process: RwLock<Option<ReloadProcess>>,
    storage_watcher: Mutex<Option<StorageWatcherHandle>>,
    storage_debounce: Mutex<Option<AbortHandle>>,
}

#[derive(Clone)]
pub struct CodexAppServerSubscriptionAdapter {
    inner: Arc<AdapterInner>,
}

impl CodexAppServerSubscriptionAdapter {
    pub fn new(client: CodexAppServerClient) -> Self {
        let (sender, _) = broadcast::channel(64);
        let last_client_generation = client.connection_generation();
        let inner = Arc::new(AdapterInner {
            client,
            sender,
            state: Mutex::new(AdapterState {
                generation: 0,
                last_client_generation,
                refresh_sequence: 0,
                pending_login: None,
                recent_login_completions: VecDeque::new(),
                status: None,
                status_generation: 0,
                usage: None,
                observation_continuous: true,
                storage_epoch: 0,
                storage_event_sequence: 0,
                verified_storage_epoch: 0,
                verified_storage_fingerprint: None,
                last_observed_storage_fingerprint: None,
                pending_login_storage_changed: false,
                reload_required: false,
                observation_gap: false,
                native_adoption_window_until: None,
                own_native_mutation: false,
                identity_confirmation_required: false,
                confirmed_identity_generation: None,
                last_verified_authenticated_fingerprint: None,
            }),
            operation_lock: AsyncMutex::new(()),
            disposed: AtomicBool::new(false),
            monitor_started: AtomicBool::new(false),
            monitor: Mutex::new(None),
            isolation_guard: RwLock::new(None),
            official_provider_enabled_guard: RwLock::new(None),
            auth_file_path_guard: RwLock::new(None),
            reload_process: RwLock::new(None),
            storage_watcher: Mutex::new(None),
            storage_debounce: Mutex::new(None),
        });
        Self { inner }
    }

    pub fn set_isolation_guard(&self, guard: Option<SubscriptionGuard>) {
        *self
            .inner
            .isolation_guard
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = guard;
    }

    pub fn set_official_provider_enabled_guard(&self, guard: Option<SubscriptionGuard>) {
        *self
            .inner
            .official_provider_enabled_guard
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = guard;
    }

    pub fn set_auth_file_path_guard(&self, guard: Option<AuthFilePathGuard>) {
        *self
            .inner
            .auth_file_path_guard
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = guard;
    }

    fn configured_auth_file_path(&self) -> Option<PathBuf> {
        self.inner
            .auth_file_path_guard
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .as_ref()
            .and_then(|guard| guard())
            .filter(|path| !path.as_os_str().is_empty())
    }

    fn has_auth_watcher_configured(&self) -> bool {
        self.inner
            .auth_file_path_guard
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .is_some()
    }

    pub fn set_reload_process(&self, process: Option<ReloadProcess>) {
        *self
            .inner
            .reload_process
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = process;
    }

    fn requires_reload(&self) -> bool {
        if !self.has_auth_watcher_configured() {
            return false;
        }
        let state = self.lock_state();
        state.reload_required || state.observation_gap
    }

    fn note_native_adoption(&self) {
        let mut state = self.lock_state();
        state.native_adoption_window_until = Some(Instant::now() + Duration::from_millis(250));
        if !state.observation_gap {
            state.reload_required = false;
        }
    }

    fn identity_continuity_confirmation_required_inner(&self) -> bool {
        let state = self.lock_state();
        state.identity_confirmation_required
            && state.confirmed_identity_generation != Some(state.storage_epoch)
    }

    fn confirm_identity_continuity_inner(&self) {
        let mut state = self.lock_state();
        state.confirmed_identity_generation = Some(state.storage_epoch);
        state.identity_confirmation_required = false;
    }

    fn mark_identity_continuity_unproven(&self) {
        let mut state = self.lock_state();
        if state.confirmed_identity_generation != Some(state.storage_epoch) {
            state.identity_confirmation_required = true;
        }
    }

    fn isolation_allowed(&self) -> bool {
        self.inner
            .isolation_guard
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .as_ref()
            .is_none_or(|guard| guard())
    }

    pub(crate) fn official_provider_enabled(&self) -> bool {
        self.inner
            .official_provider_enabled_guard
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .as_ref()
            .is_none_or(|guard| guard())
    }

    pub fn capabilities(&self) -> controlled_instance_protocol::AiSessionSubscriptionCapabilities {
        use controlled_instance_protocol::AiSessionSubscriptionCapabilities;
        let isolated = self.isolation_allowed() && !self.inner.disposed.load(Ordering::SeqCst);
        let enabled = isolated && self.official_provider_enabled();
        AiSessionSubscriptionCapabilities {
            status: isolated,
            login_interactions: if enabled {
                vec![
                    controlled_instance_protocol::AiSessionSubscriptionLoginInteraction::DeviceCode,
                    controlled_instance_protocol::AiSessionSubscriptionLoginInteraction::Browser,
                ]
            } else {
                Vec::new()
            },
            cancel_login: enabled,
            logout: isolated,
            models: enabled,
            usage: enabled,
            notifications: isolated,
        }
    }

    fn ensure_storage_watcher(&self) -> bool {
        if self.inner.disposed.load(Ordering::SeqCst) {
            return false;
        }
        let Some(file_path) = self.configured_auth_file_path() else {
            self.close_storage_watcher();
            return true;
        };
        let Some(directory) = file_path.parent().map(Path::to_path_buf) else {
            return false;
        };
        if self.lock_state().observation_continuous {
            let existing = self
                .inner
                .storage_watcher
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if existing
                .as_ref()
                .is_some_and(|handle| handle.directory == directory)
            {
                return true;
            }
        }
        self.close_storage_watcher();
        let target = file_path.file_name().map(|name| name.to_os_string());
        let watch_path = file_path.clone();
        let (sender, mut receiver) = mpsc::unbounded_channel();
        let mut watcher: RecommendedWatcher = match notify::recommended_watcher(move |event| {
            let _ = sender.send(event);
        }) {
            Ok(watcher) => watcher,
            Err(_) => {
                self.lock_state().observation_continuous = false;
                return false;
            }
        };
        if watcher
            .watch(&directory, RecursiveMode::NonRecursive)
            .is_err()
        {
            self.lock_state().observation_continuous = false;
            return false;
        }
        let inner = self.inner.clone();
        let task = tokio::spawn(async move {
            let _watcher = watcher;
            let adapter = CodexAppServerSubscriptionAdapter { inner };
            loop {
                match receiver.recv().await {
                    Some(Ok(event)) => {
                        if !storage_event_relevant(&event, target.as_deref()) {
                            continue;
                        }
                        let current = storage_fingerprint(&watch_path);
                        let unchanged = adapter
                            .lock_state()
                            .last_observed_storage_fingerprint
                            .as_deref()
                            == Some(current.as_str());
                        if unchanged {
                            continue;
                        }
                        adapter.note_storage_change(true);
                    }
                    Some(Err(_)) | None => {
                        adapter.handle_storage_watcher_interrupted();
                        break;
                    }
                }
            }
        });
        let mut state = self.lock_state();
        state.observation_continuous = true;
        state.last_observed_storage_fingerprint = Some(storage_fingerprint(&file_path));
        *self
            .inner
            .storage_watcher
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(StorageWatcherHandle {
            directory,
            task: task.abort_handle(),
        });
        true
    }

    fn close_storage_watcher(&self) {
        if let Some(handle) = self
            .inner
            .storage_watcher
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
        {
            handle.task.abort();
        }
    }

    pub(crate) fn handle_storage_watcher_interrupted(&self) {
        if self.inner.disposed.load(Ordering::SeqCst) {
            return;
        }
        self.close_storage_watcher();
        let mut state = self.lock_state();
        state.observation_continuous = false;
        state.observation_gap = true;
        state.reload_required = true;
        state.identity_confirmation_required = false;
        state.storage_epoch = state.storage_epoch.saturating_add(1);
        state.refresh_sequence = state.refresh_sequence.saturating_add(1);
        if state.pending_login.is_some() {
            state.pending_login_storage_changed = true;
        }
        drop(state);
        self.invalidate_for_storage_change();
    }

    fn note_storage_change(&self, schedule_refresh: bool) {
        if self.inner.disposed.load(Ordering::SeqCst) {
            return;
        }
        let current_fingerprint = self
            .configured_auth_file_path()
            .map(|path| storage_fingerprint(&path));
        {
            let mut state = self.lock_state();
            state.last_observed_storage_fingerprint = current_fingerprint;
            state.storage_epoch = state.storage_epoch.saturating_add(1);
            state.refresh_sequence = state.refresh_sequence.saturating_add(1);
            state.storage_event_sequence = state.storage_event_sequence.saturating_add(1);
            state.identity_confirmation_required = false;
            if state.pending_login.is_some() {
                state.pending_login_storage_changed = true;
            }
            let adopted = state.own_native_mutation
                || state
                    .native_adoption_window_until
                    .is_some_and(|until| Instant::now() <= until);
            if adopted {
                state.native_adoption_window_until = None;
                if !state.observation_gap {
                    state.reload_required = false;
                }
            } else {
                state.reload_required = true;
            }
        }
        self.invalidate_for_storage_change();
        if schedule_refresh {
            self.schedule_storage_refresh();
        }
    }

    fn invalidate_for_storage_change(&self) {
        let (previous, next) = {
            let mut state = self.lock_state();
            state.usage = None;
            let Some(previous) = state.status.clone() else {
                return;
            };
            let mut next = previous.clone();
            next.state = AgentSubscriptionState::Unverified;
            next.reload_required = Some(next.reload_required.unwrap_or(false));
            let next = Self::normalize_status_with(&state, next);
            state.status = Some(next.clone());
            state.status_generation = state.generation;
            (previous, next)
        };
        if previous == next {
            let _ = self
                .inner
                .sender
                .send(AgentSubscriptionNotification::ModelsInvalidated);
        } else {
            self.publish_status_change(Some(&previous), &next);
            if previous.state == AgentSubscriptionState::Unverified {
                let _ = self
                    .inner
                    .sender
                    .send(AgentSubscriptionNotification::ModelsInvalidated);
            }
        }
    }

    fn schedule_storage_refresh(&self) {
        self.cancel_storage_refresh();
        let sequence = self.lock_state().storage_event_sequence;
        let inner = self.inner.clone();
        let task = tokio::spawn(async move {
            tokio::time::sleep(STORAGE_SETTLE).await;
            let adapter = CodexAppServerSubscriptionAdapter { inner };
            if adapter.lock_state().storage_event_sequence != sequence {
                return;
            }
            let _ = adapter.refresh_status(false, None).await;
        });
        *self
            .inner
            .storage_debounce
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(task.abort_handle());
    }

    fn cancel_storage_refresh(&self) {
        if let Some(handle) = self
            .inner
            .storage_debounce
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
        {
            handle.abort();
        }
    }

    async fn preflight_official_operation(&self) {
        if !self.has_auth_watcher_configured() {
            return;
        }
        let Some(file_path) = self.configured_auth_file_path() else {
            return;
        };
        if !self.ensure_storage_watcher() {
            self.invalidate_for_storage_change();
            return;
        }
        let (has_status, storage_epoch, verified_epoch, verified_fingerprint) = {
            let state = self.lock_state();
            (
                state.status.is_some(),
                state.storage_epoch,
                state.verified_storage_epoch,
                state.verified_storage_fingerprint.clone(),
            )
        };
        if !has_status {
            let current = storage_fingerprint(&file_path);
            let mut state = self.lock_state();
            state.verified_storage_epoch = state.storage_epoch;
            state.verified_storage_fingerprint = Some(current);
            return;
        }
        let current_fingerprint = storage_fingerprint(&file_path);
        let missed_change = verified_fingerprint.as_deref() != Some(current_fingerprint.as_str())
            && storage_epoch == verified_epoch;
        if missed_change {
            self.note_storage_change(false);
        }
        let (continuous, epoch, verified) = {
            let state = self.lock_state();
            (
                state.observation_continuous,
                state.storage_epoch,
                state.verified_storage_epoch,
            )
        };
        if !continuous
            || epoch != verified
            || current_fingerprint
                != self
                    .lock_state()
                    .verified_storage_fingerprint
                    .clone()
                    .unwrap_or_default()
        {
            let _ = self.refresh_status(false, None).await;
        }
    }

    async fn settle_storage_changes_for_own_mutation(&self) {
        if !self.has_auth_watcher_configured() {
            return;
        }
        tokio::time::sleep(STORAGE_SETTLE).await;
        self.cancel_storage_refresh();
    }

    fn lock_state(&self) -> MutexGuard<'_, AdapterState> {
        self.inner
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn current_generation(&self) -> u64 {
        self.lock_state().generation
    }

    fn client_generation(&self) -> u64 {
        self.inner.client.connection_generation()
    }

    fn is_current_refresh(&self, generation: u64, sequence: u64, client_generation: u64) -> bool {
        if self.inner.disposed.load(Ordering::SeqCst) {
            return false;
        }
        if self.client_generation() != client_generation {
            return false;
        }
        let state = self.lock_state();
        state.generation == generation && state.refresh_sequence == sequence
    }

    fn stale_refresh_status(&self, client_generation: u64) -> AgentSubscriptionStatus {
        let current = self.client_generation();
        if current != client_generation {
            self.observe_client_generation(current);
        }
        self.current_status_or_unverified()
    }

    fn normalize_status_with(
        state: &AdapterState,
        mut status: AgentSubscriptionStatus,
    ) -> AgentSubscriptionStatus {
        status.login_pending = Some(state.pending_login.is_some());
        status.reload_required = Some(state.reload_required || state.observation_gap);
        status
    }

    fn normalize_status(
        &self,
        state: &AdapterState,
        status: AgentSubscriptionStatus,
    ) -> AgentSubscriptionStatus {
        Self::normalize_status_with(state, status)
    }

    fn publish_status_change(
        &self,
        previous: Option<&AgentSubscriptionStatus>,
        next: &AgentSubscriptionStatus,
    ) {
        if previous == Some(next) {
            return;
        }
        let identity_changed = previous.is_some_and(|previous| {
            let previous_email = previous
                .account
                .as_ref()
                .and_then(|account| account.email.clone());
            let next_email = next
                .account
                .as_ref()
                .and_then(|account| account.email.clone());
            let previous_plan = previous
                .account
                .as_ref()
                .and_then(|account| account.plan_type.clone());
            let next_plan = next
                .account
                .as_ref()
                .and_then(|account| account.plan_type.clone());
            previous.state != next.state
                || previous_email != next_email
                || previous_plan != next_plan
        });
        let _ = self
            .inner
            .sender
            .send(AgentSubscriptionNotification::Status(next.clone()));
        if identity_changed {
            let _ = self
                .inner
                .sender
                .send(AgentSubscriptionNotification::ModelsInvalidated);
        }
    }

    fn commit_status(&self, next: AgentSubscriptionStatus) -> AgentSubscriptionStatus {
        let (previous, normalized) = {
            let mut state = self.lock_state();
            let normalized = self.normalize_status(&state, next);
            let previous = state.status.replace(normalized.clone());
            state.status_generation = state.generation;
            (previous, normalized)
        };
        self.publish_status_change(previous.as_ref(), &normalized);
        normalized
    }

    fn status_for_pending(&self, base: Option<AgentSubscriptionStatus>) -> AgentSubscriptionStatus {
        let state = self.lock_state();
        let mut status = base.unwrap_or(AgentSubscriptionStatus {
            state: AgentSubscriptionState::Unverified,
            ..Default::default()
        });
        status.login_pending = Some(state.pending_login.is_some());
        status.reload_required = Some(state.reload_required || state.observation_gap);
        status
    }

    fn current_status_or_unverified(&self) -> AgentSubscriptionStatus {
        let base = self.lock_state().status.clone();
        self.status_for_pending(base)
    }

    fn observe_client_generation(&self, client_generation: u64) {
        let change = {
            let mut state = self.lock_state();
            if state.last_client_generation == client_generation {
                return;
            }
            state.last_client_generation = client_generation;
            state.generation = state.generation.saturating_add(1);
            state.refresh_sequence = state.refresh_sequence.saturating_add(1);
            state.pending_login = None;
            state.pending_login_storage_changed = false;
            state.recent_login_completions.clear();
            state.usage = None;
            if let Some(previous) = state.status.clone() {
                let mut next = self.normalize_status(&state, previous.clone());
                next.state = AgentSubscriptionState::Unverified;
                state.status = Some(next.clone());
                state.status_generation = state.generation;
                Some((previous, next))
            } else {
                None
            }
        };
        if let Some((previous, next)) = change {
            self.publish_status_change(Some(&previous), &next);
        }
    }

    fn subscribe_monitor(&self) {
        if self.inner.disposed.load(Ordering::SeqCst) {
            return;
        }
        if self
            .inner
            .monitor_started
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }
        let notifications = self.inner.client.subscribe_notifications();
        let events = self.inner.client.subscribe_events();
        let inner = self.inner.clone();
        let task = tokio::spawn(async move { run_monitor(inner, notifications, events).await });
        *self
            .inner
            .monitor
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(task.abort_handle());
    }

    fn spawn_refresh(&self, clear_pending_for_login_id: Option<String>) {
        let inner = self.inner.clone();
        tokio::spawn(async move {
            let adapter = CodexAppServerSubscriptionAdapter { inner };
            let _ = adapter
                .refresh_status(false, clear_pending_for_login_id.as_deref())
                .await;
        });
    }

    async fn ensure_ready(&self) -> Result<(), ProviderError> {
        if self.inner.disposed.load(Ordering::SeqCst) {
            return Err(unavailable("Subscription adapter is disposed."));
        }
        self.inner
            .client
            .ensure_ready()
            .await
            .map_err(|error| native_error(error, "starting Codex"))?;
        self.observe_client_generation(self.client_generation());
        Ok(())
    }

    async fn verify_official_config(&self) -> Result<(), ProviderError> {
        let config = self
            .inner
            .client
            .read_codex_config_existing()
            .await
            .map_err(|error| native_error(error, "reading Codex configuration"))?;
        let Some(config) = config else {
            return Err(unavailable("Codex app-server is not connected."));
        };
        if !codex_config_supports_official_subscription(&config) {
            return Err(ProviderError::new(
                "AGENT_SUBSCRIPTION_UNAVAILABLE",
                "Codex is not configured for the official ChatGPT provider.",
                409,
            ));
        }
        Ok(())
    }

    async fn refresh_status(
        &self,
        allow_start: bool,
        clear_pending_for_login_id: Option<&str>,
    ) -> Result<AgentSubscriptionStatus, ProviderError> {
        if self.inner.disposed.load(Ordering::SeqCst) {
            return Ok(unavailable_status());
        }
        if self.has_auth_watcher_configured() && !self.ensure_storage_watcher() {
            {
                let mut state = self.lock_state();
                if !state.observation_gap {
                    state.observation_gap = true;
                    state.reload_required = true;
                    state.storage_epoch = state.storage_epoch.saturating_add(1);
                    state.refresh_sequence = state.refresh_sequence.saturating_add(1);
                }
            }
            self.invalidate_for_storage_change();
            return Ok(self.current_status_or_unverified());
        }
        if allow_start {
            self.ensure_ready().await?;
        }
        self.observe_client_generation(self.client_generation());
        if !self.inner.client.is_connected() {
            return Ok(unavailable_status());
        }
        let generation = self.current_generation();
        let client_generation = self.client_generation();
        let storage_path = self.configured_auth_file_path();
        if let Some(path) = storage_path.as_deref() {
            let current = storage_fingerprint(path);
            let missed = {
                let state = self.lock_state();
                state.verified_storage_fingerprint.is_some()
                    && state.verified_storage_fingerprint.as_deref() != Some(current.as_str())
                    && state.storage_epoch == state.verified_storage_epoch
            };
            if missed {
                self.note_storage_change(false);
            }
        }
        let sequence = {
            let mut state = self.lock_state();
            state.refresh_sequence = state.refresh_sequence.saturating_add(1);
            state.refresh_sequence
        };
        let storage_epoch = self.lock_state().storage_epoch;
        let storage_before = storage_path.as_deref().map(storage_fingerprint);
        if self.official_provider_enabled() {
            let config = match self.inner.client.read_codex_config_existing().await {
                Ok(config) => config,
                Err(_) => {
                    if !self.is_current_refresh(generation, sequence, client_generation) {
                        return Ok(self.stale_refresh_status(client_generation));
                    }
                    if self.clear_pending_if_matches(clear_pending_for_login_id, generation) {
                        return Ok(self.current_status_or_unverified());
                    }
                    return Ok(self.commit_status(unavailable_status()));
                }
            };
            if !self.is_current_refresh(generation, sequence, client_generation) {
                return Ok(self.stale_refresh_status(client_generation));
            }
            let Some(config) = config else {
                return Ok(unavailable_status());
            };
            if !codex_config_supports_official_subscription(&config) {
                return Ok(self.commit_status(unavailable_status()));
            }
        }
        let (account, auth) = tokio::join!(
            self.inner.client.read_codex_account_existing(),
            self.inner.client.read_codex_auth_status_existing()
        );
        if !self.is_current_refresh(generation, sequence, client_generation) {
            return Ok(self.stale_refresh_status(client_generation));
        }
        let status = match (account, auth) {
            (Ok(Some(account)), Ok(Some(auth))) => {
                project_codex_subscription_status(&account, &auth)
            }
            (Err(_), _) | (_, Err(_)) | (Ok(None), _) | (_, Ok(None)) => {
                if self.clear_pending_if_matches(clear_pending_for_login_id, generation) {
                    return Ok(self.current_status_or_unverified());
                }
                return Ok(self.commit_status(unavailable_status()));
            }
        };
        if let Some(path) = storage_path.as_deref() {
            let storage_after = storage_fingerprint(path);
            let (continuous, epoch) = {
                let state = self.lock_state();
                (state.observation_continuous, state.storage_epoch)
            };
            if !continuous
                || epoch != storage_epoch
                || storage_before.as_deref() != Some(storage_after.as_str())
                || self.configured_auth_file_path().as_deref() != Some(path)
            {
                if storage_before.as_deref() != Some(storage_after.as_str()) || !continuous {
                    self.note_storage_change(false);
                }
                return Ok(self.current_status_or_unverified());
            }
            {
                let mut state = self.lock_state();
                state.verified_storage_epoch = state.storage_epoch;
                state.verified_storage_fingerprint = Some(storage_after.clone());
                state.last_observed_storage_fingerprint = Some(storage_after.clone());
                if state.reload_required || state.observation_gap {
                    drop(state);
                    self.commit_status(AgentSubscriptionStatus {
                        state: AgentSubscriptionState::Unverified,
                        ..Default::default()
                    });
                    return Ok(self.current_status_or_unverified());
                }
                if status.state == AgentSubscriptionState::Authenticated {
                    state.last_verified_authenticated_fingerprint = Some(storage_after);
                } else if status.state == AgentSubscriptionState::NotAuthenticated {
                    state.last_verified_authenticated_fingerprint = None;
                }
            }
        }
        if status.state == AgentSubscriptionState::Unverified {
            return Ok(self.current_status_or_unverified());
        }
        if let Some(login_id) = clear_pending_for_login_id {
            let mut state = self.lock_state();
            if state.pending_login.as_ref().is_some_and(|pending| {
                pending.login_id == login_id && pending.generation == generation
            }) {
                state.pending_login = None;
                state.pending_login_storage_changed = false;
            }
        }
        Ok(self.commit_status(status))
    }

    fn clear_pending_if_matches(&self, login_id: Option<&str>, generation: u64) -> bool {
        let Some(login_id) = login_id else {
            return false;
        };
        let (cleared, next) = {
            let mut state = self.lock_state();
            if state.generation != generation
                || !state.pending_login.as_ref().is_some_and(|pending| {
                    pending.login_id == login_id && pending.generation == generation
                })
            {
                return false;
            }
            state.pending_login = None;
            let next = self.normalize_status(
                &state,
                AgentSubscriptionStatus {
                    state: AgentSubscriptionState::Unverified,
                    ..Default::default()
                },
            );
            let previous = state.status.replace(next.clone());
            state.status_generation = state.generation;
            (previous, next)
        };
        self.publish_status_change(cleared.as_ref(), &next);
        true
    }

    fn storage_observation_matches(
        &self,
        storage_epoch: u64,
        storage_path: Option<&Path>,
        verified_fingerprint: Option<&str>,
    ) -> bool {
        let state = self.lock_state();
        if !state.observation_continuous
            || state.storage_epoch != storage_epoch
            || state.storage_epoch != state.verified_storage_epoch
        {
            return false;
        }
        let Some(path) = storage_path else {
            return false;
        };
        Some(storage_fingerprint(path).as_str()) == verified_fingerprint
            && self.configured_auth_file_path().as_deref() == Some(path)
    }

    async fn require_authenticated_status(&self) -> Result<AgentSubscriptionStatus, ProviderError> {
        if self.inner.disposed.load(Ordering::SeqCst) {
            return Err(unavailable("Subscription adapter is disposed."));
        }
        self.preflight_official_operation().await;
        {
            let state = self.lock_state();
            if let Some(status) = state.status.clone() {
                if status.state == AgentSubscriptionState::Authenticated
                    && state.status_generation == state.generation
                    && (!self.has_auth_watcher_configured()
                        || state.storage_epoch == state.verified_storage_epoch)
                {
                    return Ok(status);
                }
            }
        }
        self.refresh_status(false, None).await
    }

    fn require_authenticated_state(
        &self,
        status: &AgentSubscriptionStatus,
        action: &str,
    ) -> Result<(), ProviderError> {
        match status.state {
            AgentSubscriptionState::Authenticated => Ok(()),
            AgentSubscriptionState::Unverified => Err(unavailable(&format!(
                "Codex ChatGPT login could not be verified before {action}."
            ))),
            AgentSubscriptionState::Unavailable => Err(unavailable(&format!(
                "Codex app-server is unavailable before {action}."
            ))),
            AgentSubscriptionState::NotAuthenticated => Err(ProviderError::new(
                "AGENT_SUBSCRIPTION_NOT_AUTHENTICATED",
                format!("ChatGPT login is required before {action}."),
                409,
            )),
        }
    }

    fn require_readonly_client(&self, action: &str) -> Result<(), ProviderError> {
        if self.inner.disposed.load(Ordering::SeqCst) {
            return Err(unavailable("Subscription adapter is disposed."));
        }
        if !self.inner.client.is_connected() {
            return Err(unavailable(&format!(
                "Codex app-server is not running; start it before {action}."
            )));
        }
        Ok(())
    }

    fn require_verified_authenticated_status(&self, generation: u64) -> Result<(), ProviderError> {
        let state = self.lock_state();
        if state.status_generation == generation
            && state
                .status
                .as_ref()
                .is_some_and(|status| status.state == AgentSubscriptionState::Authenticated)
            && (!self.has_auth_watcher_configured()
                || (state.observation_continuous
                    && state.storage_epoch == state.verified_storage_epoch
                    && self.configured_auth_file_path().is_some_and(|path| {
                        Some(storage_fingerprint(&path).as_str())
                            == state.verified_storage_fingerprint.as_deref()
                    })))
        {
            return Ok(());
        }
        Err(unavailable("Codex ChatGPT login could not be verified."))
    }

    fn publish_usage(&self, usage: AgentSubscriptionUsage) -> AgentSubscriptionUsage {
        let _ = self
            .inner
            .sender
            .send(AgentSubscriptionNotification::Usage(usage.clone()));
        usage
    }

    async fn cancel_pending_login_inner(&self) -> Result<(), ProviderError> {
        let pending = self.lock_state().pending_login.clone();
        let Some(pending) = pending else {
            return Ok(());
        };
        self.ensure_ready().await?;
        let client_generation = self.client_generation();
        let result = self
            .inner
            .client
            .cancel_account_login(&pending.login_id)
            .await
            .map_err(|error| native_error(error, "canceling login"))?;
        let generation = self.current_generation();
        if self.client_generation() != client_generation
            || generation != pending.generation
            || !self
                .lock_state()
                .pending_login
                .as_ref()
                .is_some_and(|current| {
                    current.login_id == pending.login_id && current.generation == pending.generation
                })
        {
            return Ok(());
        }
        let status = trimmed_string(result.get("status"), 40);
        if !matches!(status.as_deref(), Some("canceled" | "notFound")) {
            return Err(subscription_error(
                "AGENT_SUBSCRIPTION_INVALID_RESPONSE",
                "Codex app-server returned an invalid login cancellation result.",
                502,
            ));
        }
        {
            let mut state = self.lock_state();
            state.pending_login = None;
            state.pending_login_storage_changed = false;
        }
        Ok(())
    }

    async fn handle_notification(&self, notification: Value) {
        if self.inner.disposed.load(Ordering::SeqCst) {
            return;
        }
        let method = notification.get("method").and_then(Value::as_str);
        let params = notification.get("params").cloned().unwrap_or(Value::Null);
        match method {
            Some("account/updated") => {
                self.cancel_storage_refresh();
                self.note_native_adoption();
                let status = self.lock_state().status.clone();
                if status
                    .as_ref()
                    .is_some_and(|status| status.state == AgentSubscriptionState::Authenticated)
                {
                    let previous = status.unwrap();
                    let next = self.commit_status(AgentSubscriptionStatus {
                        state: AgentSubscriptionState::Unverified,
                        ..Default::default()
                    });
                    let _ = previous;
                    let _ = next;
                }
                self.spawn_refresh(None);
            }
            Some("account/login/completed") => {
                self.cancel_storage_refresh();
                let success = params.get("success").and_then(Value::as_bool) == Some(true);
                if success {
                    self.note_native_adoption();
                }
                let login_id = trimmed_string(params.get("loginId"), MAX_TEXT_LENGTH);
                let Some(login_id) = login_id else {
                    self.spawn_refresh(None);
                    return;
                };
                let matched = {
                    let mut state = self.lock_state();
                    let matches = state.pending_login.as_ref().is_some_and(|pending| {
                        pending.login_id == login_id && pending.generation == state.generation
                    });
                    if matches {
                        state.pending_login = None;
                        state.pending_login_storage_changed = false;
                    } else {
                        remember_login_completion(
                            &mut state.recent_login_completions,
                            login_id,
                            success,
                        );
                    }
                    matches
                };
                if matched {
                    let base = self.lock_state().status.clone();
                    let next = self.status_for_pending(base);
                    self.commit_status(next);
                    self.spawn_refresh(None);
                } else {
                    self.spawn_refresh(None);
                }
            }
            Some("account/rateLimits/updated") => {
                let authenticated =
                    {
                        let state = self.lock_state();
                        state.status.as_ref().is_some_and(|status| {
                            status.state == AgentSubscriptionState::Authenticated
                        }) && state.status_generation == state.generation
                    };
                if authenticated
                    && params
                        .get("rateLimits")
                        .and_then(Value::as_object)
                        .is_some()
                {
                    let current = self.lock_state().usage.clone();
                    if let Some(current) = current {
                        let merged = merge_codex_usage_sparse(&current, &params);
                        if merged != current {
                            self.lock_state().usage = Some(merged.clone());
                            let _ = self
                                .inner
                                .sender
                                .send(AgentSubscriptionNotification::Usage(merged));
                        }
                    } else {
                        let inner = self.inner.clone();
                        tokio::spawn(async move {
                            let adapter = CodexAppServerSubscriptionAdapter { inner };
                            if let Ok(usage) = adapter.read_usage().await {
                                let _ = adapter.publish_usage(usage);
                            }
                        });
                    }
                }
            }
            _ => {}
        }
    }
}

fn storage_fingerprint(path: &Path) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match std::fs::symlink_metadata(path) {
            Ok(metadata) => format!(
                "{}:{}:{}:{}:{}:{}:{}:{}",
                metadata.dev(),
                metadata.ino(),
                metadata.len(),
                metadata.mtime(),
                metadata.mtime_nsec(),
                metadata.ctime(),
                metadata.ctime_nsec(),
                metadata.mode()
            ),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => "missing".to_string(),
            Err(_) => "unavailable".to_string(),
        }
    }
    #[cfg(not(unix))]
    {
        match std::fs::symlink_metadata(path) {
            Ok(metadata) => format!(
                "{}:{}",
                metadata.len(),
                metadata
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|duration| duration.as_nanos())
                    .unwrap_or(0)
            ),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => "missing".to_string(),
            Err(_) => "unavailable".to_string(),
        }
    }
}

fn storage_event_relevant(event: &Event, target: Option<&std::ffi::OsStr>) -> bool {
    if matches!(event.kind, EventKind::Access(_)) {
        return false;
    }
    let Some(target) = target else {
        return false;
    };
    event
        .paths
        .iter()
        .any(|path| path.file_name() == Some(target))
}

fn remember_login_completion(
    completions: &mut VecDeque<(String, bool)>,
    login_id: String,
    success: bool,
) {
    if let Some(index) = completions
        .iter()
        .position(|(existing, _)| existing == &login_id)
    {
        completions.remove(index);
    }
    completions.push_back((login_id, success));
    while completions.len() > MAX_COMPLETIONS {
        completions.pop_front();
    }
}

async fn run_monitor(
    inner: Arc<AdapterInner>,
    mut notifications: broadcast::Receiver<Value>,
    mut events: broadcast::Receiver<ProviderEvent>,
) {
    let adapter = CodexAppServerSubscriptionAdapter { inner };
    loop {
        tokio::select! {
            notification = notifications.recv() => match notification {
                Ok(value) => adapter.handle_notification(value).await,
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    let _ = adapter.refresh_status(false, None).await;
                }
                Err(broadcast::error::RecvError::Closed) => break,
            },
            event = events.recv() => match event {
                Ok(ProviderEvent::ConnectionChanged { connected }) => {
                    adapter.observe_client_generation(adapter.client_generation());
                    if connected {
                        adapter.spawn_refresh(None);
                    }
                }
                Ok(_) => {}
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    adapter.observe_client_generation(adapter.client_generation());
                }
                Err(broadcast::error::RecvError::Closed) => break,
            },
        }
    }
}

#[async_trait]
impl AgentSubscriptionAdapter for CodexAppServerSubscriptionAdapter {
    async fn read_status(&self) -> Result<AgentSubscriptionStatus, ProviderError> {
        if self.inner.disposed.load(Ordering::SeqCst)
            || !self.isolation_allowed()
            || !self.inner.client.is_connected()
        {
            return Ok(unavailable_status());
        }
        self.subscribe_monitor();
        let _ = self.ensure_storage_watcher();
        self.observe_client_generation(self.client_generation());
        self.refresh_status(false, None).await
    }

    fn subscribe(
        &self,
    ) -> Result<broadcast::Receiver<AgentSubscriptionNotification>, ProviderError> {
        self.subscribe_monitor();
        let _ = self.ensure_storage_watcher();
        Ok(self.inner.sender.subscribe())
    }

    async fn dispose(&self) {
        if self.inner.disposed.swap(true, Ordering::SeqCst) {
            return;
        }
        {
            let mut state = self.lock_state();
            state.generation = state.generation.saturating_add(1);
            state.refresh_sequence = state.refresh_sequence.saturating_add(1);
            state.pending_login = None;
            state.pending_login_storage_changed = false;
            state.recent_login_completions.clear();
            state.status = None;
            state.usage = None;
        }
        self.cancel_storage_refresh();
        self.close_storage_watcher();
        if let Some(handle) = self
            .inner
            .monitor
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
        {
            handle.abort();
        }
    }

    async fn start_login(&self) -> Result<AgentSubscriptionLoginInteraction, ProviderError> {
        self.start_login_with_interaction(None).await
    }

    async fn start_login_with_interaction(
        &self,
        interaction: Option<controlled_instance_protocol::AiSessionSubscriptionLoginInteraction>,
    ) -> Result<AgentSubscriptionLoginInteraction, ProviderError> {
        let browser = interaction
            == Some(controlled_instance_protocol::AiSessionSubscriptionLoginInteraction::Browser);
        let _operation = self.inner.operation_lock.lock().await;
        if self.inner.disposed.load(Ordering::SeqCst) {
            return Err(unavailable("Subscription adapter is disposed."));
        }
        if !self.isolation_allowed() {
            return Err(isolation_unavailable());
        }
        if !self.official_provider_enabled() {
            return Err(disabled_error());
        }
        if self.lock_state().pending_login.is_some() {
            return Err(subscription_error(
                "AGENT_SUBSCRIPTION_LOGIN_PENDING",
                "A ChatGPT login is already pending for this instance.",
                409,
            ));
        }
        self.subscribe_monitor();
        let _ = self.ensure_storage_watcher();
        self.preflight_official_operation().await;
        if self.requires_reload() {
            return Err(reload_required_error());
        }
        self.ensure_ready().await?;
        let generation = self.current_generation();
        let client_generation = self.client_generation();
        let storage_epoch = self.lock_state().storage_epoch;
        self.verify_official_config().await?;
        if self.inner.disposed.load(Ordering::SeqCst)
            || self.current_generation() != generation
            || self.client_generation() != client_generation
        {
            return Err(stale_result("starting login"));
        }
        let result = if browser {
            self.inner
                .client
                .start_chatgpt_browser_login()
                .await
                .map_err(|error| native_error(error, "starting login"))?
        } else {
            self.inner
                .client
                .start_chatgpt_device_code_login()
                .await
                .map_err(|error| native_error(error, "starting login"))?
        };
        let storage_changed = self.has_auth_watcher_configured() && {
            let state = self.lock_state();
            !state.observation_continuous || state.storage_epoch != storage_epoch
        };
        if self.inner.disposed.load(Ordering::SeqCst)
            || self.current_generation() != generation
            || self.client_generation() != client_generation
            || storage_changed
        {
            return Err(stale_result("starting login"));
        }
        let Some(response) = result.as_object() else {
            return Err(invalid_response("login interaction"));
        };
        let expected_type = if browser {
            "chatgpt"
        } else {
            "chatgptDeviceCode"
        };
        if response.get("type").and_then(Value::as_str) != Some(expected_type) {
            return Err(subscription_error(
                "AGENT_SUBSCRIPTION_LOGIN_UNSUPPORTED",
                "Codex app-server returned an unsupported login interaction.",
                400,
            ));
        }
        let Some(login_id) = trimmed_string(response.get("loginId"), MAX_TEXT_LENGTH) else {
            return Err(invalid_response("login interaction"));
        };
        let exchange = if browser {
            let Some(auth_url) = https_url(response.get("authUrl")) else {
                return Err(invalid_response("login interaction"));
            };
            AgentSubscriptionLoginInteraction::Browser {
                authorization_url: auth_url,
                expires_at: None,
            }
        } else {
            let Some(verification_url) = https_url(response.get("verificationUrl")) else {
                return Err(invalid_response("login interaction"));
            };
            let Some(user_code) = trimmed_string(response.get("userCode"), MAX_TEXT_LENGTH) else {
                return Err(invalid_response("login interaction"));
            };
            AgentSubscriptionLoginInteraction::DeviceCode {
                verification_url,
                user_code,
                expires_at: None,
            }
        };
        let early_completion = {
            let mut state = self.lock_state();
            let early = if let Some(index) = state
                .recent_login_completions
                .iter()
                .position(|(existing, _)| existing == &login_id)
            {
                state
                    .recent_login_completions
                    .remove(index)
                    .map(|(_, success)| success)
            } else {
                None
            };
            state.pending_login = Some(PendingLogin {
                login_id: login_id.clone(),
                generation,
            });
            state.pending_login_storage_changed = false;
            early
        };
        let current = self.lock_state().status.clone();
        let pending_status = self.status_for_pending(current);
        self.commit_status(pending_status);
        if early_completion.is_some() {
            self.spawn_refresh(Some(login_id));
        }
        Ok(exchange)
    }

    async fn cancel_login(&self) -> Result<(), ProviderError> {
        let _operation = self.inner.operation_lock.lock().await;
        if self.inner.disposed.load(Ordering::SeqCst) {
            return Err(unavailable("Subscription adapter is disposed."));
        }
        if !self.isolation_allowed() {
            return Err(isolation_unavailable());
        }
        if self.lock_state().pending_login.is_none() {
            return Ok(());
        }
        let changed = self.lock_state().pending_login_storage_changed;
        self.cancel_pending_login_inner().await?;
        if changed {
            self.refresh_status(false, None).await?;
        } else {
            let current = self.lock_state().status.clone();
            let next = self.status_for_pending(current);
            self.commit_status(next);
        }
        Ok(())
    }

    async fn logout(&self) -> Result<(), ProviderError> {
        let _operation = self.inner.operation_lock.lock().await;
        if self.inner.disposed.load(Ordering::SeqCst) {
            return Err(unavailable("Subscription adapter is disposed."));
        }
        if !self.isolation_allowed() {
            return Err(isolation_unavailable());
        }
        if self.lock_state().pending_login.is_some() {
            if let Err(error) = self.cancel_pending_login_inner().await {
                let current = self.lock_state().status.clone();
                let next = self.status_for_pending(current);
                self.commit_status(next);
                return Err(error);
            }
        }
        self.subscribe_monitor();
        let _ = self.ensure_storage_watcher();
        self.preflight_official_operation().await;
        if self.requires_reload() {
            return Err(reload_required_error());
        }
        self.ensure_ready().await?;
        let generation = self.current_generation();
        let client_generation = self.client_generation();
        if self.official_provider_enabled() {
            self.verify_official_config().await?;
        } else {
            let before = self.refresh_status(false, None).await?;
            if self.inner.disposed.load(Ordering::SeqCst)
                || self.current_generation() != generation
                || self.client_generation() != client_generation
            {
                return Err(stale_result("logging out"));
            }
            if before.state == AgentSubscriptionState::Unverified
                || before.state == AgentSubscriptionState::Unavailable
            {
                return Err(unavailable(
                    "Codex ChatGPT login could not be verified before logging out.",
                ));
            }
            if before.state == AgentSubscriptionState::NotAuthenticated {
                return Ok(());
            }
        }
        if self.inner.disposed.load(Ordering::SeqCst)
            || self.current_generation() != generation
            || self.client_generation() != client_generation
        {
            return Err(stale_result("logging out"));
        }
        self.lock_state().own_native_mutation = true;
        if let Err(error) = self.inner.client.logout_account().await {
            self.lock_state().own_native_mutation = false;
            return Err(native_error(error, "logging out"));
        }
        if self.inner.disposed.load(Ordering::SeqCst)
            || self.current_generation() != generation
            || self.client_generation() != client_generation
        {
            self.lock_state().own_native_mutation = false;
            return Err(stale_result("logging out"));
        }
        self.settle_storage_changes_for_own_mutation().await;
        let verified = self.refresh_status(false, None).await?;
        self.lock_state().own_native_mutation = false;
        if self.inner.disposed.load(Ordering::SeqCst)
            || self.current_generation() != generation
            || self.client_generation() != client_generation
        {
            return Err(stale_result("logging out"));
        }
        match verified.state {
            AgentSubscriptionState::Authenticated => {
                self.commit_status(AgentSubscriptionStatus {
                    state: AgentSubscriptionState::Unverified,
                    ..Default::default()
                });
                Err(ProviderError::new(
                    "AGENT_SUBSCRIPTION_LOGOUT_INCOMPLETE",
                    "Codex app-server still reports an authenticated account.",
                    409,
                ))
            }
            AgentSubscriptionState::Unverified | AgentSubscriptionState::Unavailable => {
                Err(unavailable("Codex app-server could not verify the logout."))
            }
            AgentSubscriptionState::NotAuthenticated => Ok(()),
        }
    }

    async fn list_models(
        &self,
        cursor: Option<&str>,
    ) -> Result<AgentSubscriptionModelPage, ProviderError> {
        if !self.isolation_allowed() {
            return Err(isolation_unavailable());
        }
        if !self.official_provider_enabled() {
            return Err(disabled_error());
        }
        self.subscribe_monitor();
        let _ = self.ensure_storage_watcher();
        self.preflight_official_operation().await;
        let status = self.require_authenticated_status().await?;
        self.require_authenticated_state(&status, "reading official models")?;
        self.require_readonly_client("reading official models")?;
        let generation = self.current_generation();
        let client_generation = self.client_generation();
        let storage_epoch = self.lock_state().storage_epoch;
        let storage_path = self.configured_auth_file_path();
        let storage_verified = self.lock_state().verified_storage_fingerprint.clone();
        self.require_verified_authenticated_status(generation)?;
        let cursor = cursor.and_then(|cursor| {
            trimmed_string(Some(&Value::String(cursor.to_string())), MAX_CURSOR_LENGTH)
        });
        let result = self
            .inner
            .client
            .list_codex_models_existing(cursor.as_deref(), Some(100), Some(true))
            .await
            .map_err(|error| native_error(error, "reading official models"))?;
        if self.inner.disposed.load(Ordering::SeqCst)
            || self.current_generation() != generation
            || self.client_generation() != client_generation
            || (self.has_auth_watcher_configured()
                && !self.storage_observation_matches(
                    storage_epoch,
                    storage_path.as_deref(),
                    storage_verified.as_deref(),
                ))
        {
            return Err(stale_result("reading models"));
        }
        let Some(result) = result else {
            return Err(unavailable(
                "Codex app-server is not running; start it before reading official models.",
            ));
        };
        project_codex_model_page(&result, cursor.as_deref())
    }

    async fn read_usage(&self) -> Result<AgentSubscriptionUsage, ProviderError> {
        if !self.isolation_allowed() {
            return Err(isolation_unavailable());
        }
        if !self.official_provider_enabled() {
            return Err(disabled_error());
        }
        self.subscribe_monitor();
        let _ = self.ensure_storage_watcher();
        self.preflight_official_operation().await;
        let status = self.require_authenticated_status().await?;
        self.require_authenticated_state(&status, "reading usage")?;
        self.require_readonly_client("reading usage")?;
        let generation = self.current_generation();
        let client_generation = self.client_generation();
        let storage_epoch = self.lock_state().storage_epoch;
        let storage_path = self.configured_auth_file_path();
        let storage_verified = self.lock_state().verified_storage_fingerprint.clone();
        self.require_verified_authenticated_status(generation)?;
        let result = self
            .inner
            .client
            .read_account_rate_limits_existing()
            .await
            .map_err(|error| native_error(error, "reading usage"))?;
        if self.inner.disposed.load(Ordering::SeqCst)
            || self.current_generation() != generation
            || self.client_generation() != client_generation
            || (self.has_auth_watcher_configured()
                && !self.storage_observation_matches(
                    storage_epoch,
                    storage_path.as_deref(),
                    storage_verified.as_deref(),
                ))
        {
            return Err(stale_result("reading usage"));
        }
        let Some(result) = result else {
            return Err(unavailable(
                "Codex app-server is not running; start it before reading usage.",
            ));
        };
        let usage = project_codex_usage(&result)?;
        let mut state = self.lock_state();
        if state.generation == generation {
            state.usage = Some(usage.clone());
        }
        Ok(usage)
    }

    async fn reload(&self) -> Result<AgentSubscriptionStatus, ProviderError> {
        let _operation = self.inner.operation_lock.lock().await;
        if self.inner.disposed.load(Ordering::SeqCst) {
            return Err(unavailable("Subscription adapter is disposed."));
        }
        if !self.isolation_allowed() {
            return Err(isolation_unavailable());
        }
        let process = self
            .inner
            .reload_process
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let Some(process) = process else {
            return Err(subscription_error(
                "AGENT_SUBSCRIPTION_UNSUPPORTED",
                "This agent does not support reloading the shared native process.",
                400,
            ));
        };
        let file_path = self.configured_auth_file_path();
        let (baseline_fingerprint, gap_before) = {
            let state = self.lock_state();
            (
                state.last_verified_authenticated_fingerprint.clone(),
                state.observation_gap,
            )
        };
        if self.has_auth_watcher_configured() && !self.ensure_storage_watcher() {
            let mut state = self.lock_state();
            state.observation_gap = true;
            state.reload_required = true;
            return Err(unavailable(
                "Codex account storage could not be observed before reloading.",
            ));
        }
        let before_fingerprint = file_path.as_deref().map(storage_fingerprint);
        self.lock_state().native_adoption_window_until = None;
        self.cancel_storage_refresh();
        if let Err(error) = process().await {
            if error.code.starts_with("AGENT_SUBSCRIPTION_") {
                return Err(error);
            }
            return Err(ProviderError::new(
                "AGENT_SUBSCRIPTION_RELOAD_FAILED",
                if error.message.is_empty() {
                    "The Codex shared process could not be reloaded.".to_string()
                } else {
                    error.message
                },
                503,
            ));
        }
        {
            let mut state = self.lock_state();
            state.pending_login = None;
            state.pending_login_storage_changed = false;
            state.recent_login_completions.clear();
        }
        if let Err(error) = self.inner.client.ensure_ready().await {
            return Err(ProviderError::new(
                "AGENT_SUBSCRIPTION_RELOAD_FAILED",
                format!(
                    "Codex shared process could not start after reloading: {}",
                    error.message
                ),
                503,
            ));
        }
        self.observe_client_generation(self.client_generation());
        if self.has_auth_watcher_configured() && !self.ensure_storage_watcher() {
            let mut state = self.lock_state();
            state.observation_gap = true;
            state.reload_required = true;
            drop(state);
            self.commit_status(AgentSubscriptionStatus {
                state: AgentSubscriptionState::Unverified,
                ..Default::default()
            });
            return Err(unavailable(
                "Codex account storage could not be verified after reloading.",
            ));
        }
        let after_restart_fingerprint = file_path.as_deref().map(storage_fingerprint);
        if file_path.is_some() && before_fingerprint != after_restart_fingerprint {
            self.note_storage_change(true);
            return Err(subscription_error(
                "AGENT_SUBSCRIPTION_RELOAD_STALE",
                "Codex account storage changed while reloading the shared process.",
                409,
            ));
        }
        {
            let mut state = self.lock_state();
            state.observation_gap = false;
            state.reload_required = false;
        }
        let status = self.refresh_status(false, None).await?;
        if !matches!(
            status.state,
            AgentSubscriptionState::Authenticated | AgentSubscriptionState::NotAuthenticated
        ) {
            self.lock_state().reload_required = true;
            self.commit_status(AgentSubscriptionStatus {
                state: AgentSubscriptionState::Unverified,
                ..Default::default()
            });
            return Err(unavailable(
                "Codex account state could not be verified after reloading.",
            ));
        }
        match status.state {
            AgentSubscriptionState::Authenticated => {
                let continuity_proven = !gap_before
                    && baseline_fingerprint.is_some()
                    && after_restart_fingerprint == baseline_fingerprint;
                if !continuity_proven {
                    self.mark_identity_continuity_unproven();
                }
                self.lock_state().last_verified_authenticated_fingerprint =
                    after_restart_fingerprint;
            }
            AgentSubscriptionState::NotAuthenticated => {
                self.lock_state().last_verified_authenticated_fingerprint = None;
            }
            _ => {}
        }
        Ok(self.lock_state().status.clone().unwrap_or(status))
    }

    fn identity_continuity_confirmation_required(&self) -> bool {
        self.identity_continuity_confirmation_required_inner()
    }

    fn confirm_identity_continuity(&self) {
        self.confirm_identity_continuity_inner();
    }
}

fn isolation_unavailable() -> ProviderError {
    ProviderError::new(
        "AGENT_SUBSCRIPTION_ISOLATION_UNAVAILABLE",
        "The instance Codex account storage is not isolated.",
        409,
    )
}

fn reload_required_error() -> ProviderError {
    ProviderError::new(
        "AGENT_SUBSCRIPTION_RELOAD_REQUIRED",
        "Reload the Codex shared process before continuing official account operations.",
        409,
    )
}

fn disabled_error() -> ProviderError {
    ProviderError::new(
        "AGENT_SUBSCRIPTION_DISABLED",
        "The Codex built-in provider is disabled for this instance.",
        409,
    )
}

fn unavailable(message: &str) -> ProviderError {
    ProviderError::new("AGENT_SUBSCRIPTION_UNAVAILABLE", message, 503)
}

fn unavailable_status() -> AgentSubscriptionStatus {
    AgentSubscriptionStatus {
        state: AgentSubscriptionState::Unavailable,
        ..Default::default()
    }
}

fn subscription_error(code: &str, message: &str, status: u16) -> ProviderError {
    ProviderError::new(code, message, status)
}

fn stale_result(action: &str) -> ProviderError {
    ProviderError::new(
        "AGENT_SUBSCRIPTION_STALE_RESULT",
        format!("Codex app-server connection changed while {action}."),
        409,
    )
}

fn invalid_response(label: &str) -> ProviderError {
    ProviderError::new(
        "AGENT_SUBSCRIPTION_INVALID_RESPONSE",
        format!("Codex app-server returned an invalid {label}."),
        502,
    )
}

fn native_error(error: ProviderError, action: &str) -> ProviderError {
    if error.code.starts_with("AGENT_SUBSCRIPTION_") {
        return error;
    }
    if error.code == "AI_SESSION_PROVIDER_UNAVAILABLE" {
        return ProviderError::new(
            "AGENT_SUBSCRIPTION_UNAVAILABLE",
            format!(
                "Codex app-server is unavailable while {action}: {}",
                error.message
            ),
            503,
        );
    }
    ProviderError::new(
        "AGENT_SUBSCRIPTION_NATIVE_ERROR",
        format!("Codex app-server failed while {action}: {}", error.message),
        502,
    )
}

fn trimmed_string(value: Option<&Value>, max_length: usize) -> Option<String> {
    let value = value?.as_str()?.trim();
    if value.is_empty() || value.chars().count() > max_length {
        return None;
    }
    Some(value.to_string())
}

fn https_url(value: Option<&Value>) -> Option<String> {
    let text = trimmed_string(value, 4096)?;
    let parsed = Url::parse(&text).ok()?;
    (parsed.scheme() == "https").then_some(text)
}

fn allowed_chatgpt_base_url(value: Option<&Value>) -> bool {
    let Some(value) = value else {
        return true;
    };
    if value.is_null() || value.as_str() == Some("") {
        return true;
    }
    let Some(text) = trimmed_string(Some(value), 4096) else {
        return false;
    };
    let Ok(url) = Url::parse(&text) else {
        return false;
    };
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host) = url.host_str().map(str::to_ascii_lowercase) else {
        return false;
    };
    ALLOWED_CHATGPT_HOSTS.contains(&host.as_str())
        || ALLOWED_CHATGPT_SUFFIXES
            .iter()
            .any(|suffix| host.ends_with(suffix))
}

fn codex_config_supports_official_subscription(result: &Value) -> bool {
    let Some(config) = result.get("config").and_then(Value::as_object) else {
        return false;
    };
    if trimmed_string(config.get("model_provider"), MAX_TEXT_LENGTH).as_deref() != Some("openai") {
        return false;
    }
    if trimmed_string(config.get("cli_auth_credentials_store"), 80).as_deref() != Some("file") {
        return false;
    }
    allowed_chatgpt_base_url(config.get("openai_base_url"))
        && allowed_chatgpt_base_url(config.get("chatgpt_base_url"))
}

fn project_codex_model_page(
    result: &Value,
    cursor: Option<&str>,
) -> Result<AgentSubscriptionModelPage, ProviderError> {
    let Some(data) = result.get("data").and_then(Value::as_array) else {
        return Err(subscription_error(
            "AGENT_SUBSCRIPTION_INVALID_RESPONSE",
            "Codex app-server returned an invalid model page.",
            502,
        ));
    };
    let mut models = Vec::new();
    for entry in data.iter().take(MAX_MODELS_PER_PAGE) {
        let Some(model) = entry.as_object() else {
            continue;
        };
        let Some(model_upstream_name) = trimmed_string(model.get("model"), MAX_TEXT_LENGTH) else {
            continue;
        };
        let model_name = trimmed_string(model.get("displayName"), MAX_TEXT_LENGTH)
            .unwrap_or_else(|| model_upstream_name.clone());
        let visible = match model.get("hidden") {
            None => true,
            Some(Value::Bool(hidden)) => !hidden,
            Some(_) => false,
        };
        models.push(AgentSubscriptionModel {
            model_name,
            model_upstream_name,
            is_default: model.get("isDefault").and_then(Value::as_bool),
            visible: Some(visible),
        });
    }
    let next_cursor = trimmed_string(result.get("nextCursor"), MAX_CURSOR_LENGTH);
    if next_cursor.is_some() && next_cursor.as_deref() == cursor {
        return Err(subscription_error(
            "AGENT_SUBSCRIPTION_INVALID_RESPONSE",
            "Codex app-server repeated a model page cursor.",
            502,
        ));
    }
    Ok(AgentSubscriptionModelPage {
        models,
        next_cursor,
    })
}

fn usage_window_from_native(
    limit_id: &str,
    slot: &str,
    value: Option<&Value>,
) -> Option<AgentSubscriptionUsageWindow> {
    let snapshot = value?.as_object()?;
    let used_percent = snapshot
        .get("usedPercent")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite());
    let duration = snapshot
        .get("windowDurationMins")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && *value >= 0.0 && value.fract() == 0.0)
        .map(|value| value as u32);
    let resets_at = snapshot
        .get("resetsAt")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && *value >= 0.0)
        .and_then(|seconds| DateTime::<Utc>::from_timestamp(seconds as i64, 0))
        .map(|date| date.to_rfc3339_opts(SecondsFormat::Millis, true));
    if used_percent.is_none() && duration.is_none() && resets_at.is_none() {
        return None;
    }
    Some(AgentSubscriptionUsageWindow {
        id: Some(format!("{limit_id}:{slot}")),
        used_percent,
        window_duration_minutes: duration,
        resets_at,
    })
}

fn usage_windows_from_snapshot(
    limit_id: &str,
    snapshot: &Value,
) -> Vec<AgentSubscriptionUsageWindow> {
    [
        usage_window_from_native(limit_id, "primary", snapshot.get("primary")),
        usage_window_from_native(limit_id, "secondary", snapshot.get("secondary")),
    ]
    .into_iter()
    .flatten()
    .collect()
}

fn normalize_limit_id(value: Option<&Value>) -> String {
    trimmed_string(value, 100).unwrap_or_else(|| "codex".to_string())
}

fn project_codex_usage(result: &Value) -> Result<AgentSubscriptionUsage, ProviderError> {
    let mut windows = Vec::new();
    if let Some(by_limit) = result
        .get("rateLimitsByLimitId")
        .and_then(Value::as_object)
        .filter(|by_limit| !by_limit.is_empty())
    {
        let mut entries: Vec<_> = by_limit.iter().collect();
        entries.sort_by(|(left, _), (right, _)| left.cmp(right));
        for (limit_id, snapshot) in entries {
            windows.extend(usage_windows_from_snapshot(limit_id, snapshot));
        }
    } else if let Some(snapshot) = result.get("rateLimits") {
        let limit_id = normalize_limit_id(snapshot.get("limitId"));
        windows.extend(usage_windows_from_snapshot(&limit_id, snapshot));
    } else {
        return Err(subscription_error(
            "AGENT_SUBSCRIPTION_INVALID_RESPONSE",
            "Codex app-server returned no usage windows.",
            502,
        ));
    }
    if windows.is_empty() {
        return Err(subscription_error(
            "AGENT_SUBSCRIPTION_INVALID_RESPONSE",
            "Codex app-server returned no usage windows.",
            502,
        ));
    }
    Ok(AgentSubscriptionUsage { windows })
}

fn merge_codex_usage_sparse(
    current: &AgentSubscriptionUsage,
    result: &Value,
) -> AgentSubscriptionUsage {
    let Some(snapshot) = result.get("rateLimits") else {
        return current.clone();
    };
    let limit_id = normalize_limit_id(snapshot.get("limitId"));
    let updates = usage_windows_from_snapshot(&limit_id, snapshot);
    if updates.is_empty() {
        return current.clone();
    }
    let mut windows: BTreeMap<String, AgentSubscriptionUsageWindow> = current
        .windows
        .iter()
        .enumerate()
        .map(|(index, window)| {
            let key = window
                .id
                .clone()
                .unwrap_or_else(|| format!("legacy:{index}"));
            (key, window.clone())
        })
        .collect();
    for update in updates {
        let key = update.id.clone().unwrap_or_default();
        match windows.get(&key) {
            Some(existing) => {
                let merged = AgentSubscriptionUsageWindow {
                    id: Some(key.clone()),
                    used_percent: update.used_percent.or(existing.used_percent),
                    window_duration_minutes: update
                        .window_duration_minutes
                        .or(existing.window_duration_minutes),
                    resets_at: update.resets_at.clone().or(existing.resets_at.clone()),
                };
                windows.insert(key, merged);
            }
            None => {
                windows.insert(key, update);
            }
        }
    }
    AgentSubscriptionUsage {
        windows: windows.into_values().collect(),
    }
}

fn project_account_details(account: Option<&Value>) -> Option<AgentSubscriptionAccountDetails> {
    let account = account?.as_object()?;
    let email = trimmed_string(account.get("email"), 320);
    let plan_type = trimmed_string(account.get("planType"), 80);
    if email.is_none() && plan_type.is_none() {
        return None;
    }
    Some(AgentSubscriptionAccountDetails { email, plan_type })
}

pub fn project_codex_subscription_status(
    account_result: &Value,
    auth_result: &Value,
) -> AgentSubscriptionStatus {
    let account = account_result.get("account").and_then(Value::as_object);
    let auth_method = trimmed_string(auth_result.get("authMethod"), 80);
    let requires_openai = account_result
        .get("requiresOpenaiAuth")
        .and_then(Value::as_bool)
        == Some(true)
        && auth_result
            .get("requiresOpenaiAuth")
            .and_then(Value::as_bool)
            == Some(true);
    if !requires_openai {
        return AgentSubscriptionStatus {
            state: AgentSubscriptionState::Unavailable,
            ..Default::default()
        };
    }
    if account.is_none() && auth_method.is_none() {
        return AgentSubscriptionStatus {
            state: AgentSubscriptionState::NotAuthenticated,
            ..Default::default()
        };
    }
    if account
        .and_then(|account| account.get("type"))
        .and_then(Value::as_str)
        == Some("chatgpt")
        && auth_method.as_deref() == Some("chatgpt")
    {
        return AgentSubscriptionStatus {
            state: AgentSubscriptionState::Authenticated,
            account: project_account_details(account_result.get("account")),
            ..Default::default()
        };
    }
    AgentSubscriptionStatus {
        state: AgentSubscriptionState::Unavailable,
        ..Default::default()
    }
}

use chrono::{SecondsFormat, Utc};
use controlled_instance_ai_session::{
    AgentSubscriptionAccountDetails, AgentSubscriptionAdapter, AgentSubscriptionLoginInteraction,
    AgentSubscriptionModelPage, AgentSubscriptionNotification, AgentSubscriptionState,
    AgentSubscriptionStatus, AgentSubscriptionUsage, AiSessionController, ProviderError,
};
use controlled_instance_protocol::{
    AgentSubscriptionCatalogDiff, AgentSubscriptionCatalogDiffQuery,
    AgentSubscriptionCatalogModel, AgentSubscriptionCatalogPage, AgentSubscriptionCatalogQuery,
    AgentSubscriptionEventPayload, AgentSubscriptionLoginCancelResult,
    AgentSubscriptionLoginExchange, AgentSubscriptionLoginStartInput,
    AgentSubscriptionLoginStartResult, AgentSubscriptionLogoutResult,
    AgentSubscriptionReloadInput, AgentSubscriptionReloadResult, AgentSubscriptionSnapshot,
    AgentSubscriptionSnapshotState, AgentSubscriptionUsageSnapshot, AgentSubscriptionUsageWindow,
    EventScope, AGENT_SUBSCRIPTION_EVENT_UPDATED,
};
use std::{
    collections::BTreeMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex as StdMutex, Weak,
    },
};
use tokio::{
    sync::{broadcast, Mutex},
    task::AbortHandle,
};
use url::Url;
use uuid::Uuid;

const MAX_CATALOG_MODELS: usize = 5000;
const MAX_USAGE_WINDOWS: usize = 16;

pub struct AgentSubscriptionService {
    instance_id: String,
    controller: Arc<AiSessionController>,
    events: crate::events::EventBus,
    streams: Mutex<BTreeMap<String, Arc<SubscriptionStream>>>,
}

struct SubscriptionStream {
    agent: String,
    stream_id: String,
    adapter: Arc<dyn AgentSubscriptionAdapter>,
    events: crate::events::EventBus,
    state: Mutex<SubscriptionState>,
    disposed: AtomicBool,
    listener: StdMutex<Option<AbortHandle>>,
}

struct SubscriptionState {
    revision: u64,
    models_revision: u64,
    usage_revision: u64,
    initialized: bool,
    snapshot: AgentSubscriptionSnapshot,
    catalog_snapshots: BTreeMap<u64, Vec<AgentSubscriptionCatalogModel>>,
    usage: Option<Vec<AgentSubscriptionUsageWindow>>,
}

impl AgentSubscriptionService {
    pub fn new(
        instance_id: impl Into<String>,
        controller: Arc<AiSessionController>,
        events: crate::events::EventBus,
    ) -> Self {
        Self {
            instance_id: instance_id.into(),
            controller,
            events,
            streams: Mutex::new(BTreeMap::new()),
        }
    }

    pub async fn snapshot(&self, agent: &str) -> Result<AgentSubscriptionSnapshot, ProviderError> {
        self.ensure_stream(agent).await?.snapshot().await
    }

    /// Last authoritative snapshot without waiting on the stream. `None` means
    /// it has not been read yet (or the lock is busy), never "logged out".
    pub fn cached_snapshot(&self, agent: &str) -> Option<AgentSubscriptionSnapshot> {
        let stream = {
            let streams = self.streams.try_lock().ok()?;
            streams.get(agent.trim())?.clone()
        };
        let state = stream.state.try_lock().ok()?;
        state.initialized.then(|| state.snapshot.clone())
    }

    /// Last complete catalog cached from a paged read. `None` must not be
    /// treated as an empty catalog.
    pub fn cached_models(
        &self,
        agent: &str,
    ) -> Option<Vec<AgentSubscriptionCatalogModel>> {
        let stream = {
            let streams = self.streams.try_lock().ok()?;
            streams.get(agent.trim())?.clone()
        };
        let state = stream.state.try_lock().ok()?;
        if !state.initialized {
            return None;
        }
        state
            .catalog_snapshots
            .get(&state.models_revision)
            .cloned()
    }

    pub async fn start_login(
        &self,
        agent: &str,
        input: AgentSubscriptionLoginStartInput,
    ) -> Result<AgentSubscriptionLoginStartResult, ProviderError> {
        let interaction = self
            .ensure_stream(agent)
            .await?
            .start_login(input.confirm_reauthorize, input.interaction)
            .await?;
        Ok(AgentSubscriptionLoginStartResult { interaction })
    }

    pub async fn cancel_login(
        &self,
        agent: &str,
    ) -> Result<AgentSubscriptionLoginCancelResult, ProviderError> {
        self.ensure_stream(agent)
            .await?
            .cancel_login()
            .await
            .map(|_| AgentSubscriptionLoginCancelResult { canceled: true })
    }

    pub async fn reload(
        &self,
        agent: &str,
        input: AgentSubscriptionReloadInput,
    ) -> Result<AgentSubscriptionReloadResult, ProviderError> {
        self.ensure_stream(agent)
            .await?
            .reload(input.confirm_reload)
            .await
    }

    pub async fn cancel_pending_login_if_any(&self, agent: &str) -> Result<(), ProviderError> {
        let normalized = agent.trim();
        if normalized.is_empty() {
            return Ok(());
        }
        let stream = self.streams.lock().await.get(normalized).cloned();
        let Some(stream) = stream else {
            return Ok(());
        };
        stream.cancel_pending_login_if_any().await
    }

    pub async fn logout(
        &self,
        agent: &str,
    ) -> Result<AgentSubscriptionLogoutResult, ProviderError> {
        self.ensure_stream(agent).await?.logout().await
    }

    pub async fn models(
        &self,
        agent: &str,
        query: AgentSubscriptionCatalogQuery,
    ) -> Result<AgentSubscriptionCatalogPage, ProviderError> {
        self.ensure_stream(agent).await?.models(query).await
    }

    pub async fn models_diff(
        &self,
        agent: &str,
        query: AgentSubscriptionCatalogDiffQuery,
    ) -> Result<AgentSubscriptionCatalogDiff, ProviderError> {
        self.ensure_stream(agent).await?.models_diff(query).await
    }

    pub async fn usage(
        &self,
        agent: &str,
    ) -> Result<AgentSubscriptionUsageSnapshot, ProviderError> {
        self.ensure_stream(agent).await?.usage().await
    }

    pub async fn dispose(&self) {
        let streams = std::mem::take(&mut *self.streams.lock().await);
        for stream in streams.values() {
            stream.disposed.store(true, Ordering::SeqCst);
            if let Some(handle) = stream
                .listener
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .take()
            {
                handle.abort();
            }
        }
    }

    async fn ensure_stream(&self, agent: &str) -> Result<Arc<SubscriptionStream>, ProviderError> {
        let normalized = agent.trim();
        if normalized.is_empty() || normalized.chars().count() > 120 {
            return Err(ProviderError::new(
                "AGENT_SUBSCRIPTION_AGENT_INVALID",
                "An agent is required for subscription operations.",
                400,
            ));
        }
        let mut streams = self.streams.lock().await;
        if let Some(existing) = streams.get(normalized) {
            if existing.disposed.load(Ordering::SeqCst) {
                return Err(ProviderError::new(
                    "AGENT_SUBSCRIPTION_UNAVAILABLE",
                    "The subscription adapter is shutting down.",
                    503,
                ));
            }
            return Ok(existing.clone());
        }
        let adapter = self
            .controller
            .subscription_adapter(normalized)
            .ok_or_else(|| {
                ProviderError::new(
                    "AGENT_SUBSCRIPTION_UNSUPPORTED",
                    format!("{normalized} does not support native subscription operations."),
                    400,
                )
            })?;
        let receiver = adapter.subscribe()?;
        let stream_id = format!("ags_{}_{}_{}", self.instance_id, normalized, Uuid::new_v4());
        let updated_at = now_iso();
        let snapshot = AgentSubscriptionSnapshot {
            stream_id: stream_id.clone(),
            revision: 0,
            state: AgentSubscriptionSnapshotState::Unavailable,
            login_pending: false,
            reload_required: false,
            account: None,
            models_revision: Some(0),
            usage_revision: Some(0),
            updated_at,
        };
        let stream = Arc::new(SubscriptionStream {
            agent: normalized.to_string(),
            stream_id,
            adapter,
            events: self.events.clone(),
            state: Mutex::new(SubscriptionState {
                revision: 0,
                models_revision: 0,
                usage_revision: 0,
                initialized: false,
                snapshot,
                catalog_snapshots: BTreeMap::new(),
                usage: None,
            }),
            disposed: AtomicBool::new(false),
            listener: StdMutex::new(None),
        });
        let weak = Arc::downgrade(&stream);
        let task = tokio::spawn(async move {
            listen_for_subscription_notifications(weak, receiver).await;
        });
        *stream
            .listener
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(task.abort_handle());
        streams.insert(normalized.to_string(), stream.clone());
        Ok(stream)
    }
}

impl SubscriptionStream {
    fn assert_active(&self) -> Result<(), ProviderError> {
        if self.disposed.load(Ordering::SeqCst) {
            return Err(ProviderError::new(
                "AGENT_SUBSCRIPTION_UNAVAILABLE",
                "The subscription adapter is shutting down.",
                503,
            ));
        }
        Ok(())
    }

    async fn snapshot(&self) -> Result<AgentSubscriptionSnapshot, ProviderError> {
        self.assert_active()?;
        let mut state = self.state.lock().await;
        self.ensure_current_status(&mut state).await?;
        Ok(state.snapshot.clone())
    }

    async fn start_login(
        &self,
        confirm_reauthorize: bool,
        interaction: Option<controlled_instance_protocol::AiSessionSubscriptionLoginInteraction>,
    ) -> Result<AgentSubscriptionLoginExchange, ProviderError> {
        self.assert_active()?;
        let mut state = self.state.lock().await;
        self.ensure_current_status(&mut state).await?;
        if state.snapshot.state == AgentSubscriptionSnapshotState::Authenticated
            && !confirm_reauthorize
        {
            return Err(ProviderError::new(
                "AGENT_SUBSCRIPTION_REAUTH_REQUIRED",
                "Reauthorizing replaces the active subscription account for this instance. Confirm before continuing.",
                409,
            ));
        }
        let interaction = self
            .adapter
            .start_login_with_interaction(interaction)
            .await?;
        self.assert_active()?;
        self.set_login_pending(&mut state, true);
        protocol_login_interaction(interaction)
    }

    async fn cancel_login(&self) -> Result<(), ProviderError> {
        self.assert_active()?;
        let mut state = self.state.lock().await;
        self.assert_active()?;
        if !state.initialized {
            self.initialize(&mut state).await?;
        }
        self.adapter.cancel_login().await?;
        self.assert_active()?;
        self.set_login_pending(&mut state, false);
        Ok(())
    }

    async fn cancel_pending_login_if_any(&self) -> Result<(), ProviderError> {
        self.assert_active()?;
        let mut state = self.state.lock().await;
        self.assert_active()?;
        if !state.snapshot.login_pending {
            return Ok(());
        }
        if !state.initialized {
            self.initialize(&mut state).await?;
        }
        self.adapter.cancel_login().await?;
        self.assert_active()?;
        self.set_login_pending(&mut state, false);
        Ok(())
    }

    async fn reload(
        &self,
        confirm_reload: bool,
    ) -> Result<AgentSubscriptionReloadResult, ProviderError> {
        self.assert_active()?;
        let mut state = self.state.lock().await;
        self.assert_active()?;
        if !confirm_reload {
            return Err(ProviderError::new(
                "AGENT_SUBSCRIPTION_RELOAD_CONFIRMATION_REQUIRED",
                "Confirm reloading the Codex shared process before continuing.",
                409,
            ));
        }
        self.ensure_current_status(&mut state).await?;
        if !state.snapshot.reload_required {
            return Ok(AgentSubscriptionReloadResult {
                snapshot: state.snapshot.clone(),
            });
        }
        let status = self.adapter.reload().await?;
        self.assert_active()?;
        self.apply_status(&mut state, status);
        Ok(AgentSubscriptionReloadResult {
            snapshot: state.snapshot.clone(),
        })
    }

    async fn logout(&self) -> Result<AgentSubscriptionLogoutResult, ProviderError> {
        self.assert_active()?;
        let mut state = self.state.lock().await;
        self.assert_active()?;
        if !state.initialized {
            self.initialize(&mut state).await?;
        }
        self.adapter.logout().await?;
        self.assert_active()?;
        let status = self.adapter.read_status().await?;
        self.assert_active()?;
        self.apply_status(&mut state, status);
        Ok(AgentSubscriptionLogoutResult {
            snapshot: state.snapshot.clone(),
        })
    }

    async fn models(
        &self,
        query: AgentSubscriptionCatalogQuery,
    ) -> Result<AgentSubscriptionCatalogPage, ProviderError> {
        self.assert_active()?;
        let mut state = self.state.lock().await;
        self.assert_active()?;
        if !state.initialized {
            self.initialize(&mut state).await?;
        }
        if query
            .stream_id
            .as_deref()
            .is_some_and(|stream_id| stream_id != self.stream_id)
        {
            return Err(ProviderError::new(
                "AGENT_SUBSCRIPTION_CATALOG_STALE",
                "The subscription stream changed. Reload the model catalog.",
                409,
            ));
        }
        if query
            .models_revision
            .is_some_and(|revision| revision != state.models_revision)
        {
            return Err(ProviderError::new(
                "AGENT_SUBSCRIPTION_CATALOG_STALE",
                "The official model catalog changed. Reload the model catalog.",
                409,
            ));
        }
        let page = self.adapter.list_models(query.cursor.as_deref()).await?;
        self.assert_active()?;
        let parsed = catalog_page(self, &state, page)?;
        if query.cursor.is_none() && parsed.next_cursor.is_none() {
            let revision = state.models_revision;
            cache_catalog(&mut state, revision, parsed.models.clone());
        }
        Ok(parsed)
    }

    async fn models_diff(
        &self,
        query: AgentSubscriptionCatalogDiffQuery,
    ) -> Result<AgentSubscriptionCatalogDiff, ProviderError> {
        self.assert_active()?;
        let mut state = self.state.lock().await;
        self.assert_active()?;
        if !state.initialized {
            self.initialize(&mut state).await?;
        }
        if query
            .stream_id
            .as_deref()
            .is_some_and(|stream_id| stream_id != self.stream_id)
        {
            return Err(ProviderError::new(
                "AGENT_SUBSCRIPTION_CATALOG_STALE",
                "The subscription stream changed. Reload the model catalog.",
                409,
            ));
        }
        if query.from_revision > state.models_revision {
            return Err(ProviderError::new(
                "AGENT_SUBSCRIPTION_CATALOG_STALE",
                "The requested model catalog revision is not available.",
                409,
            ));
        }
        if query.from_revision == state.models_revision {
            return Ok(AgentSubscriptionCatalogDiff {
                stream_id: self.stream_id.clone(),
                from_revision: query.from_revision,
                models_revision: state.models_revision,
                upserted: Vec::new(),
                removed: Vec::new(),
                updated_at: now_iso(),
            });
        }
        let Some(previous) = state.catalog_snapshots.get(&query.from_revision).cloned() else {
            return Err(ProviderError::new(
                "AGENT_SUBSCRIPTION_CATALOG_RESET_REQUIRED",
                "The official model catalog changed across revisions that are no longer cached. Reload the full catalog.",
                409,
            ));
        };
        let mut current = state.catalog_snapshots.get(&state.models_revision).cloned();
        if current.is_none() {
            let revision = state.models_revision;
            let fetched = self.load_full_catalog().await?;
            self.assert_active()?;
            if revision != state.models_revision {
                return Err(ProviderError::new(
                    "AGENT_SUBSCRIPTION_CATALOG_STALE",
                    "The official model catalog changed while loading it.",
                    409,
                ));
            }
            cache_catalog(&mut state, revision, fetched.clone());
            current = Some(fetched);
        }
        let current = current.unwrap_or_default();
        let previous_by_key: BTreeMap<&str, &AgentSubscriptionCatalogModel> = previous
            .iter()
            .map(|model| (model.model_upstream_name.as_str(), model))
            .collect();
        let current_by_key: BTreeMap<&str, &AgentSubscriptionCatalogModel> = current
            .iter()
            .map(|model| (model.model_upstream_name.as_str(), model))
            .collect();
        let upserted = current
            .iter()
            .filter(|model| {
                previous_by_key
                    .get(model.model_upstream_name.as_str())
                    .is_none_or(|old| *old != *model)
            })
            .cloned()
            .collect();
        let removed = previous_by_key
            .keys()
            .filter(|key| !current_by_key.contains_key(**key))
            .map(|key| (*key).to_string())
            .collect();
        Ok(AgentSubscriptionCatalogDiff {
            stream_id: self.stream_id.clone(),
            from_revision: query.from_revision,
            models_revision: state.models_revision,
            upserted,
            removed,
            updated_at: now_iso(),
        })
    }

    async fn usage(&self) -> Result<AgentSubscriptionUsageSnapshot, ProviderError> {
        self.assert_active()?;
        let mut state = self.state.lock().await;
        self.assert_active()?;
        if !state.initialized {
            self.initialize(&mut state).await?;
        }
        let usage = self.adapter.read_usage().await?;
        self.assert_active()?;
        let windows = normalized_usage(usage)?;
        self.apply_usage(&mut state, windows);
        Ok(AgentSubscriptionUsageSnapshot {
            stream_id: self.stream_id.clone(),
            usage_revision: state.usage_revision,
            windows: state.usage.clone().unwrap_or_default(),
            updated_at: now_iso(),
        })
    }

    async fn load_full_catalog(&self) -> Result<Vec<AgentSubscriptionCatalogModel>, ProviderError> {
        let mut models = Vec::new();
        let mut seen_cursors = std::collections::BTreeSet::new();
        let mut cursor: Option<String> = None;
        let mut pages = 0usize;
        loop {
            pages += 1;
            if pages > 100 {
                return Err(invalid_response("model catalog"));
            }
            let page = self.adapter.list_models(cursor.as_deref()).await?;
            self.assert_active()?;
            if page.models.len() > MAX_CATALOG_MODELS {
                return Err(invalid_response("model catalog page"));
            }
            let mut upserted = Vec::with_capacity(page.models.len());
            for model in page.models {
                upserted.push(AgentSubscriptionCatalogModel {
                    model_name: normalized_owned_text(Some(model.model_name), 240)
                        .ok_or_else(|| invalid_response("model catalog page"))?,
                    model_upstream_name: normalized_owned_text(
                        Some(model.model_upstream_name),
                        240,
                    )
                    .ok_or_else(|| invalid_response("model catalog page"))?,
                    is_default: model.is_default,
                    visible: model.visible.unwrap_or(true),
                });
            }
            models.extend(upserted);
            if models.len() > MAX_CATALOG_MODELS {
                return Err(invalid_response("model catalog"));
            }
            let Some(next_cursor) = page
                .next_cursor
                .and_then(|cursor| normalized_owned_text(Some(cursor), 4096))
            else {
                return Ok(models);
            };
            if !seen_cursors.insert(next_cursor.clone()) {
                return Err(invalid_response("model catalog page"));
            }
            cursor = Some(next_cursor);
        }
    }

    async fn ensure_current_status(
        &self,
        state: &mut SubscriptionState,
    ) -> Result<(), ProviderError> {
        if !state.initialized {
            return self.initialize(state).await;
        }
        let status = self.adapter.read_status().await?;
        self.assert_active()?;
        self.apply_status(state, status);
        Ok(())
    }

    async fn initialize(&self, state: &mut SubscriptionState) -> Result<(), ProviderError> {
        let status = self.adapter.read_status().await?;
        self.assert_active()?;
        state.initialized = true;
        state.snapshot = status_snapshot(self, state, status);
        Ok(())
    }

    fn apply_status(&self, state: &mut SubscriptionState, status: AgentSubscriptionStatus) {
        if !state.initialized {
            state.initialized = true;
            state.snapshot = status_snapshot(self, state, status);
            return;
        }
        let next = status_snapshot(self, state, status);
        self.commit_snapshot(state, next);
    }

    fn set_login_pending(&self, state: &mut SubscriptionState, pending: bool) {
        let next = AgentSubscriptionSnapshot {
            stream_id: self.stream_id.clone(),
            revision: state.revision,
            state: state.snapshot.state,
            login_pending: pending,
            reload_required: state.snapshot.reload_required,
            account: state.snapshot.account.clone(),
            models_revision: Some(state.models_revision),
            usage_revision: Some(state.usage_revision),
            updated_at: now_iso(),
        };
        self.commit_snapshot(state, next);
    }

    fn apply_usage(
        &self,
        state: &mut SubscriptionState,
        windows: Vec<AgentSubscriptionUsageWindow>,
    ) {
        if state.usage.as_ref() == Some(&windows) {
            return;
        }
        state.usage = Some(windows);
        state.usage_revision = state.usage_revision.saturating_add(1);
        let next = AgentSubscriptionSnapshot {
            stream_id: self.stream_id.clone(),
            revision: state.revision,
            state: state.snapshot.state,
            login_pending: state.snapshot.login_pending,
            reload_required: state.snapshot.reload_required,
            account: state.snapshot.account.clone(),
            models_revision: Some(state.models_revision),
            usage_revision: Some(state.usage_revision),
            updated_at: now_iso(),
        };
        self.commit_snapshot(state, next);
    }

    fn commit_snapshot(&self, state: &mut SubscriptionState, next: AgentSubscriptionSnapshot) {
        if snapshot_fingerprint(&state.snapshot) == snapshot_fingerprint(&next) {
            return;
        }
        state.revision = state.revision.saturating_add(1);
        state.snapshot = AgentSubscriptionSnapshot {
            revision: state.revision,
            updated_at: now_iso(),
            ..next
        };
        let payload = AgentSubscriptionEventPayload {
            stream_id: state.snapshot.stream_id.clone(),
            revision: state.snapshot.revision,
            state: state.snapshot.state,
            login_pending: state.snapshot.login_pending,
            reload_required: state.snapshot.reload_required,
            models_revision: state.snapshot.models_revision,
            usage_revision: state.snapshot.usage_revision,
            updated_at: state.snapshot.updated_at.clone(),
        };
        let value = serde_json::to_value(payload).unwrap_or(serde_json::Value::Null);
        self.events.publish_scoped(
            AGENT_SUBSCRIPTION_EVENT_UPDATED,
            value,
            EventScope {
                agent: Some(self.agent.clone()),
                ..Default::default()
            },
        );
    }

    async fn apply_notification(&self, notification: AgentSubscriptionNotification) {
        let _ = self.try_apply_notification(notification).await;
    }

    async fn try_apply_notification(
        &self,
        notification: AgentSubscriptionNotification,
    ) -> Result<(), ProviderError> {
        self.assert_active()?;
        let mut state = self.state.lock().await;
        self.assert_active()?;
        match notification {
            AgentSubscriptionNotification::Status(status) => {
                if !state.initialized {
                    self.initialize(&mut state).await?;
                }
                self.apply_status(&mut state, status);
            }
            AgentSubscriptionNotification::ModelsInvalidated => {
                if !state.initialized {
                    self.initialize(&mut state).await?;
                }
                state.models_revision = state.models_revision.saturating_add(1);
                prune_catalog_snapshots(&mut state);
                let next = AgentSubscriptionSnapshot {
                    stream_id: self.stream_id.clone(),
                    revision: state.revision,
                    state: state.snapshot.state,
                    login_pending: state.snapshot.login_pending,
                    reload_required: state.snapshot.reload_required,
                    account: state.snapshot.account.clone(),
                    models_revision: Some(state.models_revision),
                    usage_revision: Some(state.usage_revision),
                    updated_at: now_iso(),
                };
                self.commit_snapshot(&mut state, next);
            }
            AgentSubscriptionNotification::Usage(usage) => {
                if !state.initialized {
                    self.initialize(&mut state).await?;
                }
                let windows = normalized_usage(usage)?;
                self.apply_usage(&mut state, windows);
            }
        }
        Ok(())
    }

    async fn refresh_after_lag(&self) {
        if self.assert_active().is_err() {
            return;
        }
        let mut state = self.state.lock().await;
        if self.assert_active().is_err() {
            return;
        }
        if !state.initialized {
            let _ = self.initialize(&mut state).await;
            return;
        }
        if let Ok(status) = self.adapter.read_status().await {
            if self.assert_active().is_ok() {
                self.apply_status(&mut state, status);
            }
        }
        state.models_revision = state.models_revision.saturating_add(1);
        prune_catalog_snapshots(&mut state);
        let next = AgentSubscriptionSnapshot {
            stream_id: self.stream_id.clone(),
            revision: state.revision,
            state: state.snapshot.state,
            login_pending: state.snapshot.login_pending,
            reload_required: state.snapshot.reload_required,
            account: state.snapshot.account.clone(),
            models_revision: Some(state.models_revision),
            usage_revision: Some(state.usage_revision),
            updated_at: now_iso(),
        };
        self.commit_snapshot(&mut state, next);
    }
}

async fn listen_for_subscription_notifications(
    weak: Weak<SubscriptionStream>,
    mut receiver: broadcast::Receiver<AgentSubscriptionNotification>,
) {
    loop {
        match receiver.recv().await {
            Ok(notification) => {
                let Some(stream) = weak.upgrade() else {
                    return;
                };
                if stream.disposed.load(Ordering::SeqCst) {
                    return;
                }
                stream.apply_notification(notification).await;
            }
            Err(broadcast::error::RecvError::Lagged(_)) => {
                let Some(stream) = weak.upgrade() else {
                    return;
                };
                if stream.disposed.load(Ordering::SeqCst) {
                    return;
                }
                stream.refresh_after_lag().await;
            }
            Err(broadcast::error::RecvError::Closed) => return,
        }
    }
}

fn status_snapshot(
    stream: &SubscriptionStream,
    state: &SubscriptionState,
    status: AgentSubscriptionStatus,
) -> AgentSubscriptionSnapshot {
    AgentSubscriptionSnapshot {
        stream_id: stream.stream_id.clone(),
        revision: state.revision,
        state: protocol_state(status.state),
        login_pending: status.login_pending.unwrap_or(state.snapshot.login_pending),
        reload_required: status.reload_required.unwrap_or(false),
        account: status.account.map(protocol_account),
        models_revision: Some(state.models_revision),
        usage_revision: Some(state.usage_revision),
        updated_at: now_iso(),
    }
}

fn protocol_state(state: AgentSubscriptionState) -> AgentSubscriptionSnapshotState {
    match state {
        AgentSubscriptionState::NotAuthenticated => {
            AgentSubscriptionSnapshotState::NotAuthenticated
        }
        AgentSubscriptionState::Authenticated => AgentSubscriptionSnapshotState::Authenticated,
        AgentSubscriptionState::Unverified => AgentSubscriptionSnapshotState::Unverified,
        AgentSubscriptionState::Unavailable => AgentSubscriptionSnapshotState::Unavailable,
    }
}

fn protocol_account(
    account: AgentSubscriptionAccountDetails,
) -> controlled_instance_protocol::AgentSubscriptionAccountDetails {
    controlled_instance_protocol::AgentSubscriptionAccountDetails {
        email: normalized_owned_text(account.email, 320),
        plan_type: normalized_owned_text(account.plan_type, 80),
    }
}

fn cache_catalog(
    state: &mut SubscriptionState,
    revision: u64,
    models: Vec<AgentSubscriptionCatalogModel>,
) {
    state.catalog_snapshots.insert(revision, models);
    prune_catalog_snapshots(state);
}

fn prune_catalog_snapshots(state: &mut SubscriptionState) {
    let keep_from = state.models_revision.saturating_sub(1);
    state
        .catalog_snapshots
        .retain(|revision, _| *revision >= keep_from);
}

fn snapshot_fingerprint(snapshot: &AgentSubscriptionSnapshot) -> impl PartialEq {
    (
        snapshot.state,
        snapshot.login_pending,
        snapshot.reload_required,
        snapshot.account.clone(),
        snapshot.models_revision,
        snapshot.usage_revision,
    )
}

fn catalog_page(
    stream: &SubscriptionStream,
    state: &SubscriptionState,
    page: AgentSubscriptionModelPage,
) -> Result<AgentSubscriptionCatalogPage, ProviderError> {
    if page.models.len() > MAX_CATALOG_MODELS {
        return Err(invalid_response("model catalog page"));
    }
    let models = page
        .models
        .into_iter()
        .map(|model| {
            Ok(AgentSubscriptionCatalogModel {
                model_name: normalized_owned_text(Some(model.model_name), 240)
                    .ok_or_else(|| invalid_response("model catalog page"))?,
                model_upstream_name: normalized_owned_text(Some(model.model_upstream_name), 240)
                    .ok_or_else(|| invalid_response("model catalog page"))?,
                is_default: model.is_default,
                visible: model.visible.unwrap_or(true),
            })
        })
        .collect::<Result<Vec<_>, ProviderError>>()?;
    Ok(AgentSubscriptionCatalogPage {
        stream_id: stream.stream_id.clone(),
        models_revision: state.models_revision,
        models,
        next_cursor: page
            .next_cursor
            .and_then(|cursor| normalized_owned_text(Some(cursor), 4096)),
        updated_at: now_iso(),
    })
}

fn normalized_usage(
    usage: AgentSubscriptionUsage,
) -> Result<Vec<AgentSubscriptionUsageWindow>, ProviderError> {
    if usage.windows.len() > MAX_USAGE_WINDOWS {
        return Err(invalid_response("usage snapshot"));
    }
    Ok(usage
        .windows
        .into_iter()
        .map(|window| AgentSubscriptionUsageWindow {
            id: normalized_owned_text(window.id, 120),
            used_percent: window.used_percent.filter(|value| value.is_finite()),
            window_duration_minutes: window.window_duration_minutes,
            resets_at: window
                .resets_at
                .and_then(|value| normalized_datetime(&value)),
        })
        .collect())
}

fn protocol_login_interaction(
    interaction: AgentSubscriptionLoginInteraction,
) -> Result<AgentSubscriptionLoginExchange, ProviderError> {
    match interaction {
        AgentSubscriptionLoginInteraction::DeviceCode {
            verification_url,
            user_code,
            expires_at,
        } => Ok(AgentSubscriptionLoginExchange::DeviceCode {
            verification_url: validated_https_url(verification_url)?,
            user_code: normalized_owned_text(Some(user_code), 240)
                .ok_or_else(|| invalid_response("login interaction"))?,
            expires_at: validated_expiry(expires_at)?,
        }),
        AgentSubscriptionLoginInteraction::Browser {
            authorization_url,
            expires_at,
        } => Ok(AgentSubscriptionLoginExchange::Browser {
            authorization_url: validated_https_url(authorization_url)?,
            expires_at: validated_expiry(expires_at)?,
        }),
    }
}

fn validated_https_url(value: String) -> Result<String, ProviderError> {
    let value = normalized_owned_text(Some(value), 4096)
        .ok_or_else(|| invalid_response("login interaction"))?;
    let parsed = Url::parse(&value).map_err(|_| invalid_response("login interaction"))?;
    if parsed.scheme() != "https" {
        return Err(invalid_response("login interaction"));
    }
    Ok(value)
}

fn validated_expiry(value: Option<String>) -> Result<Option<String>, ProviderError> {
    value
        .map(|value| {
            normalized_datetime(&value).ok_or_else(|| invalid_response("login interaction"))
        })
        .transpose()
}

fn invalid_response(label: &str) -> ProviderError {
    ProviderError::new(
        "AGENT_SUBSCRIPTION_INVALID_RESPONSE",
        format!("The agent subscription adapter returned an invalid {label}."),
        502,
    )
}

fn normalized_owned_text(value: Option<String>, max: usize) -> Option<String> {
    let value = value?.trim().to_string();
    if value.is_empty() || value.chars().count() > max {
        return None;
    }
    Some(value)
}

fn normalized_datetime(value: &str) -> Option<String> {
    let value = value.trim();
    if !value.ends_with('Z') {
        return None;
    }
    chrono::DateTime::parse_from_rfc3339(value).ok()?;
    Some(value.to_string())
}

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

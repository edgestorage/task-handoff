use super::{
    script_runner::{
        run_script_source_with_hooks, script_outcome_disposition, script_outcome_summary,
        ScriptCancellation, ScriptOutcomeDisposition, ScriptRunError, ScriptRunHooks,
        ScriptRunOutcome, SCRIPT_SILENT_EXIT_CODE,
    },
    script_runtime::{ScriptRuntimePublisher, ScriptRuntimeTracker},
    script_source::workspace_root_from_env,
    session_store::{SessionTriggerStore, SessionTriggerStoreError},
    store::{TriggerStore, TriggerStoreError},
};
use controlled_instance_ai_session::{
    normalize_ai_session_message_trigger, AiSessionController, AiSessionMessageDeliveryState,
    AiSessionMessageInput, ProviderError, ProviderMessageInput,
};
use controlled_instance_protocol::{
    AiSessionMessageTriggerSourceType, ScriptTriggerRuntime, ScriptTriggerRuntimeStatus,
    ScriptTriggerSource, SessionTrigger, SessionTriggerEventType, SessionTriggerRun,
    SessionTriggerRunStatus, TriggerConfig, TriggerDelivery, TriggerDeliveryState,
    TriggerDeployment, TriggerEventType, TriggerExecutionResult, TriggerSourceV2, TriggerWhenBusy,
};
use serde_json::{Map, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
};
use thiserror::Error;

#[derive(Debug, Clone)]
pub struct TriggerExecuteInput {
    pub config: TriggerConfig,
    pub deployment: TriggerDeployment,
    pub event_type: TriggerEventType,
    pub event_summary: Option<String>,
    pub prompt_override: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SessionTriggerExecutionResult {
    pub trigger: SessionTrigger,
    pub run: SessionTriggerRun,
    pub result: Value,
}

#[derive(Debug, Error)]
#[error("{message}")]
pub struct SessionTriggerExecutionError {
    pub code: String,
    pub status_code: u16,
    pub message: String,
    pub trigger: Option<SessionTrigger>,
    pub run: Option<SessionTriggerRun>,
}

impl SessionTriggerExecutionError {
    fn store(error: SessionTriggerStoreError) -> Self {
        Self {
            code: error.code().to_string(),
            status_code: error.status_code(),
            message: error.to_string(),
            trigger: None,
            run: None,
        }
    }

    fn provider(
        error: ProviderError,
        trigger: Option<SessionTrigger>,
        run: Option<SessionTriggerRun>,
    ) -> Self {
        Self {
            code: error.code.clone(),
            status_code: error.status_code,
            message: error.message.clone(),
            trigger,
            run,
        }
    }
}

#[derive(Debug, Error)]
pub enum TriggerExecutionError {
    #[error(
        "Triggers are unavailable while the controlled instance is draining for a runtime update."
    )]
    Draining,
    #[error(transparent)]
    Provider(#[from] ProviderError),
    #[error(transparent)]
    Store(#[from] TriggerStoreError),
}

impl TriggerExecutionError {
    pub fn code(&self) -> &str {
        match self {
            Self::Draining => "TRIGGER_RUNTIME_DRAINING",
            Self::Provider(error) => &error.code,
            Self::Store(TriggerStoreError::Invalid(_)) => "TRIGGER_INVALID",
            Self::Store(_) => "TRIGGER_PERSISTENCE_FAILED",
        }
    }

    pub fn status_code(&self) -> u16 {
        match self {
            Self::Draining => 400,
            Self::Provider(error) => error.status_code,
            Self::Store(TriggerStoreError::Invalid(_)) => 400,
            Self::Store(_) => 500,
        }
    }
}

pub struct TriggerExecutor {
    store: Arc<TriggerStore>,
    ai_sessions: Arc<AiSessionController>,
    session_store: Option<Arc<SessionTriggerStore>>,
    draining: AtomicBool,
    workspace: PathBuf,
    script_runs: Mutex<HashMap<String, Vec<Arc<ScriptCancellation>>>>,
    script_runs_changed: tokio::sync::Notify,
    script_runtime: ScriptRuntimeTracker,
}

impl TriggerExecutor {
    pub fn new(store: Arc<TriggerStore>, ai_sessions: Arc<AiSessionController>) -> Self {
        Self {
            store,
            ai_sessions,
            session_store: None,
            draining: AtomicBool::new(false),
            workspace: workspace_root_from_env(),
            script_runs: Mutex::new(HashMap::new()),
            script_runs_changed: tokio::sync::Notify::new(),
            script_runtime: ScriptRuntimeTracker::new(""),
        }
    }

    pub fn with_workspace(mut self, workspace: impl Into<PathBuf>) -> Self {
        self.workspace = workspace.into();
        self
    }

    pub fn with_session_store(mut self, store: Arc<SessionTriggerStore>) -> Self {
        self.script_runtime.set_instance_id(store.instance_id());
        self.session_store = Some(store);
        self
    }

    pub fn set_script_runtime_publisher(&self, publisher: Option<ScriptRuntimePublisher>) {
        self.script_runtime.set_publisher(publisher);
    }

    pub fn script_runtime_snapshot(
        &self,
        session_trigger_id: &str,
    ) -> Option<ScriptTriggerRuntime> {
        self.script_runtime.snapshot(session_trigger_id)
    }

    pub fn retain_script_runtimes(&self, session_trigger_ids: &HashSet<String>) {
        self.script_runtime.retain_only(session_trigger_ids);
    }

    pub fn begin_drain(&self) {
        self.draining.store(true, Ordering::SeqCst);
        self.abort_all_scripts();
    }

    pub fn end_drain(&self) {
        self.draining.store(false, Ordering::SeqCst);
    }

    pub async fn wait_for_scripts_to_stop(&self) {
        loop {
            let changed = self.script_runs_changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            if self
                .script_runs
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .is_empty()
            {
                return;
            }
            changed.await;
        }
    }

    pub fn is_draining(&self) -> bool {
        self.draining.load(Ordering::SeqCst)
    }

    pub async fn execute(
        &self,
        input: TriggerExecuteInput,
    ) -> Result<TriggerExecutionResult, TriggerExecutionError> {
        if self.is_draining() {
            return Err(TriggerExecutionError::Draining);
        }
        let run = self.store.start_run(
            &input.config,
            &input.deployment,
            input.event_type,
            input.event_summary.clone(),
        )?;
        let text = input
            .prompt_override
            .clone()
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| {
                render_prompt(
                    &input.config.action.prompt_template,
                    &input.config,
                    input.event_type,
                    input.event_summary.as_deref().unwrap_or_default(),
                )
            });
        let message = AiSessionMessageInput {
            message: text,
            ..AiSessionMessageInput::default()
        };
        let mut provider_input = ProviderMessageInput::from_wire(&message);
        provider_input.trigger = normalize_ai_session_message_trigger(
            &input.config.name,
            match input.event_type {
                TriggerEventType::Manual => AiSessionMessageTriggerSourceType::Manual,
                TriggerEventType::Schedule => AiSessionMessageTriggerSourceType::Schedule,
                TriggerEventType::FileChange => AiSessionMessageTriggerSourceType::FileChange,
                TriggerEventType::AiSession => AiSessionMessageTriggerSourceType::AiSession,
            },
            Some(&input.config.config_hash),
            input.event_summary.as_deref(),
        );
        let result = match self
            .ai_sessions
            .send_message_with_steering(
                &input.deployment.target.ai_session_id,
                provider_input,
                input.config.policy.when_busy == TriggerWhenBusy::Steer,
            )
            .await
        {
            Ok(result) => result,
            Err(error) => {
                if error.code == "AI_SESSION_NOT_FOUND" {
                    if let Err(store_error) = self
                        .store
                        .delete_deployment(&input.deployment.config_hash, input.deployment.key())
                    {
                        tracing::warn!(%store_error, "failed to delete a missing AI session trigger deployment");
                    }
                }
                let _ = self.store.complete_run(&run, Some(&error.message));
                return Err(TriggerExecutionError::Provider(error));
            }
        };
        let completed = self
            .store
            .complete_run(&run, None)?
            .ok_or_else(|| TriggerStoreError::Invalid("Trigger run disappeared.".to_string()))?;
        Ok(TriggerExecutionResult {
            run: completed,
            result: trigger_action_result(&result),
        })
    }

    pub async fn execute_session_trigger(
        &self,
        session_trigger_id: &str,
        event_type: SessionTriggerEventType,
        event_summary: Option<String>,
        prompt_override: Option<String>,
        source_event_id: Option<String>,
        source_cursor: Option<String>,
    ) -> Result<SessionTriggerExecutionResult, SessionTriggerExecutionError> {
        let mut event_summary = event_summary;
        if self.is_draining() {
            return Err(SessionTriggerExecutionError {
                code: "TRIGGER_RUNTIME_DRAINING".to_string(),
                status_code: 400,
                message:
                    "Triggers are unavailable while the controlled instance is draining for a runtime update."
                        .to_string(),
                trigger: None,
                run: None,
            });
        }
        let Some(store) = self.session_store.as_ref() else {
            return Err(SessionTriggerExecutionError {
                code: "TRIGGER_SESSION_TRIGGER_NOT_FOUND".to_string(),
                status_code: 404,
                message: "Session trigger not found.".to_string(),
                trigger: None,
                run: None,
            });
        };
        let mut trigger = store
            .get_session_trigger(session_trigger_id)
            .map_err(SessionTriggerExecutionError::store)?
            .ok_or_else(|| SessionTriggerExecutionError {
                code: "TRIGGER_SESSION_TRIGGER_NOT_FOUND".to_string(),
                status_code: 404,
                message: "Session trigger not found.".to_string(),
                trigger: None,
                run: None,
            })?;
        let observed = match &trigger.source {
            TriggerSourceV2::Script(source)
                if event_type == SessionTriggerEventType::Script
                    && source.run_with_instance == Some(true) =>
            {
                let outcome = self.observe_script(store, &trigger, source).await;
                let current = store
                    .get_session_trigger(session_trigger_id)
                    .map_err(SessionTriggerExecutionError::store)?;
                let current = current
                    .filter(|current| current.is_runnable() && current.source == trigger.source);
                if self.is_draining()
                    || outcome
                        .as_ref()
                        .is_err_and(|error| error.code == "TRIGGER_SCRIPT_CANCELLED")
                    || current.is_none()
                {
                    return Err(SessionTriggerExecutionError {
                        code: "TRIGGER_SCRIPT_CANCELLED".to_string(),
                        status_code: 409,
                        message: "Script execution was cancelled.".to_string(),
                        trigger: None,
                        run: None,
                    });
                }
                trigger = current.expect("active script rule was checked");
                Some(outcome)
            }
            _ => None,
        };
        let (reserved_trigger, reservation) = store
            .reserve_run(
                &trigger.session_trigger_id,
                event_type,
                event_summary.clone(),
                source_event_id,
                source_cursor,
            )
            .map_err(SessionTriggerExecutionError::store)?;
        let started = store
            .start_run(&reservation.run_id)
            .map_err(SessionTriggerExecutionError::store)?;
        let mut script_failure = None;
        let request_id = started
            .delivery
            .as_ref()
            .map(|delivery| delivery.request_id.clone())
            .or_else(|| {
                reservation
                    .delivery
                    .as_ref()
                    .map(|delivery| delivery.request_id.clone())
            })
            .unwrap_or_default();
        if matches!(trigger.source, TriggerSourceV2::Script(_))
            && event_type == SessionTriggerEventType::Script
        {
            let latest_state = store
                .get_session_trigger(&trigger.session_trigger_id)
                .map_err(SessionTriggerExecutionError::store)?
                .map(|trigger| trigger.state);
            if latest_state != Some(controlled_instance_protocol::SessionTriggerState::Active) {
                let message = format!(
                    "Session trigger is {}.",
                    latest_state
                        .map(|state| format!("{state:?}").to_lowercase())
                        .unwrap_or_else(|| "missing".to_string())
                );
                let settled = store.settle_run(
                    &reservation.run_id,
                    SessionTriggerRunStatus::Failed,
                    Some(&message),
                    reservation.delivery.clone(),
                );
                let (trigger, run) = match settled {
                    Ok((trigger, run)) => (trigger, Some(run)),
                    Err(store_error) => {
                        tracing::warn!(%store_error, "failed to settle an inactive script trigger run");
                        (None, None)
                    }
                };
                return Err(SessionTriggerExecutionError {
                    code: "TRIGGER_SESSION_TRIGGER_INACTIVE".to_string(),
                    status_code: 409,
                    message,
                    trigger,
                    run,
                });
            }
            let TriggerSourceV2::Script(source) = &trigger.source else {
                unreachable!("script source was matched");
            };
            let outcome = match observed {
                Some(outcome) => outcome,
                None => self.observe_script(store, &trigger, source).await,
            };
            match outcome {
                Ok(outcome) => match script_outcome_disposition(&outcome) {
                    ScriptOutcomeDisposition::Skip => {
                        let delivery = started.delivery.as_ref().map(|delivery| TriggerDelivery {
                            request_id: delivery.request_id.clone(),
                            message_id: None,
                            state: TriggerDeliveryState::None,
                        });
                        let (updated, run) = store
                            .settle_run(
                                &reservation.run_id,
                                SessionTriggerRunStatus::Skipped,
                                Some("Script exited with code 2; notification skipped."),
                                delivery,
                            )
                            .map_err(SessionTriggerExecutionError::store)?;
                        return Ok(SessionTriggerExecutionResult {
                            trigger: updated.unwrap_or(reserved_trigger),
                            run,
                            result: serde_json::json!({
                                "skipped": true,
                                "exitCode": SCRIPT_SILENT_EXIT_CODE,
                            }),
                        });
                    }
                    ScriptOutcomeDisposition::Trigger => {
                        event_summary = Some(script_outcome_summary(&outcome));
                    }
                    ScriptOutcomeDisposition::Failure => {
                        let summary = script_outcome_summary(&outcome);
                        event_summary = Some(summary.clone());
                        script_failure = Some(summary);
                    }
                },
                Err(error) => {
                    if error.code == "TRIGGER_SCRIPT_CANCELLED" {
                        let settled = store.settle_run(
                            &reservation.run_id,
                            SessionTriggerRunStatus::Failed,
                            Some(&error.message),
                            reservation.delivery.clone(),
                        );
                        let (trigger, run) = match settled {
                            Ok((trigger, run)) => (trigger, Some(run)),
                            Err(store_error) => {
                                tracing::warn!(%store_error, "failed to settle a cancelled script trigger run");
                                (None, None)
                            }
                        };
                        return Err(SessionTriggerExecutionError {
                            code: error.code.to_string(),
                            status_code: error.status_code,
                            message: error.message,
                            trigger,
                            run,
                        });
                    }
                    let summary = format!("Script failed before triggering:\n{}", error.message);
                    event_summary = Some(summary.clone());
                    script_failure = Some(summary);
                }
            }
        }
        let text = prompt_override
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| {
                render_session_prompt(
                    &trigger.action.prompt_template,
                    &reserved_trigger,
                    event_type,
                    event_summary.as_deref().unwrap_or_default(),
                )
            });
        let message = AiSessionMessageInput {
            message: text,
            client_request_id: (!request_id.is_empty()).then_some(request_id.clone()),
            ..AiSessionMessageInput::default()
        };
        let message_id = started
            .delivery
            .as_ref()
            .and_then(|delivery| delivery.message_id.clone())
            .or_else(|| {
                reservation
                    .delivery
                    .as_ref()
                    .and_then(|delivery| delivery.message_id.clone())
            });
        let mut provider_input = ProviderMessageInput::from_wire(&message);
        provider_input.message_id = message_id.clone();
        provider_input.trigger = normalize_ai_session_message_trigger(
            &trigger.name,
            match event_type {
                SessionTriggerEventType::Manual => AiSessionMessageTriggerSourceType::Manual,
                SessionTriggerEventType::Schedule => AiSessionMessageTriggerSourceType::Schedule,
                SessionTriggerEventType::FileChange => {
                    AiSessionMessageTriggerSourceType::FileChange
                }
                SessionTriggerEventType::AiSession => AiSessionMessageTriggerSourceType::AiSession,
                SessionTriggerEventType::Script => AiSessionMessageTriggerSourceType::Script,
            },
            Some(&trigger.session_trigger_id),
            event_summary.as_deref(),
        );
        let result = match self
            .ai_sessions
            .send_message_with_steering(
                &trigger.target.ai_session_id,
                provider_input,
                trigger.policy.when_busy == TriggerWhenBusy::Steer,
            )
            .await
        {
            Ok(result) => result,
            Err(error) => {
                if error.code == "AI_SESSION_NOT_FOUND" {
                    if let Err(store_error) = store.session_removed(&trigger.target.ai_session_id) {
                        tracing::warn!(%store_error, "failed to remove session triggers for a missing AI session");
                    }
                }
                let delivery = started.delivery.as_ref().map(|delivery| TriggerDelivery {
                    state: TriggerDeliveryState::Unknown,
                    ..delivery.clone()
                });
                let settled = store.settle_run(
                    &reservation.run_id,
                    SessionTriggerRunStatus::Failed,
                    Some(&error.message),
                    delivery,
                );
                let (trigger, run) = match settled {
                    Ok((trigger, run)) => (trigger, Some(run)),
                    Err(store_error) => {
                        tracing::warn!(%store_error, "failed to settle a failed session trigger run");
                        (None, None)
                    }
                };
                return Err(SessionTriggerExecutionError::provider(error, trigger, run));
            }
        };
        let delivery = TriggerDelivery {
            request_id,
            message_id: result_message_id(&result).or(message_id),
            state: if result.action.action == "queue" {
                TriggerDeliveryState::Queued
            } else {
                TriggerDeliveryState::Written
            },
        };
        let (updated, run) = store
            .settle_run(
                &reservation.run_id,
                if script_failure.is_some() {
                    SessionTriggerRunStatus::Failed
                } else {
                    SessionTriggerRunStatus::Completed
                },
                script_failure.as_deref(),
                Some(delivery),
            )
            .map_err(SessionTriggerExecutionError::store)?;
        Ok(SessionTriggerExecutionResult {
            trigger: updated.unwrap_or(reserved_trigger),
            run,
            result: trigger_action_result(&result),
        })
    }

    pub async fn reconcile_unknown_deliveries(
        &self,
    ) -> Result<Vec<(SessionTrigger, SessionTriggerRun)>, SessionTriggerStoreError> {
        let Some(store) = self.session_store.as_ref() else {
            return Ok(Vec::new());
        };
        let candidates = store.uncertain_deliveries()?;
        let mut reconciled = Vec::new();
        for run in candidates {
            let Some(message_id) = run
                .delivery
                .as_ref()
                .and_then(|delivery| delivery.message_id.as_deref())
            else {
                continue;
            };
            let state = match self
                .ai_sessions
                .message_delivery_state(&run.target.ai_session_id, message_id)
                .await
            {
                Some(AiSessionMessageDeliveryState::Queued) => TriggerDeliveryState::Queued,
                Some(AiSessionMessageDeliveryState::Written) => TriggerDeliveryState::Written,
                None => continue,
            };
            if let Some((Some(trigger), run)) = store.reconcile_delivery(&run.run_id, state)? {
                reconciled.push((trigger, run));
            }
        }
        Ok(reconciled)
    }

    async fn observe_script(
        &self,
        store: &SessionTriggerStore,
        trigger: &SessionTrigger,
        source: &ScriptTriggerSource,
    ) -> Result<ScriptRunOutcome, ScriptRunError> {
        let cancellation = Arc::new(ScriptCancellation::new());
        self.register_script_run(&trigger.session_trigger_id, cancellation.clone());
        let runnable = !self.is_draining()
            && store
                .get_session_trigger(&trigger.session_trigger_id)
                .ok()
                .flatten()
                .is_some_and(|current| current.is_runnable());
        if !runnable {
            cancellation.cancel();
        }
        if cancellation.is_cancelled() {
            self.unregister_script_run(&trigger.session_trigger_id, &cancellation);
            return Err(script_cancelled_error());
        }
        let expiry = trigger
            .expires_at
            .as_deref()
            .filter(|_| source.run_with_instance == Some(true))
            .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
            .map(|value| {
                value
                    .signed_duration_since(chrono::Utc::now())
                    .to_std()
                    .unwrap_or_default()
            });
        let generation = self
            .script_runtime
            .begin(&trigger.session_trigger_id, &trigger.target.ai_session_id);
        let runtime_tracker = self.script_runtime.clone();
        let runtime_trigger_id = trigger.session_trigger_id.clone();
        let spawn_tracker = runtime_tracker.clone();
        let spawn_trigger_id = runtime_trigger_id.clone();
        let hooks = ScriptRunHooks {
            on_spawn: Some(Arc::new(move || {
                spawn_tracker.mark_running(&spawn_trigger_id, generation);
            })),
            on_output_line: Some(Arc::new(move |line| {
                runtime_tracker.record_line(
                    &runtime_trigger_id,
                    generation,
                    line.stream,
                    &line.text,
                );
            })),
        };
        let run = run_script_source_with_hooks(
            source,
            self.workspace.as_path(),
            cancellation.clone(),
            hooks,
        );
        tokio::pin!(run);
        let outcome = tokio::select! {
            biased;
            _ = async {
                if let Some(expiry) = expiry {
                    tokio::time::sleep(expiry).await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => {
                cancellation.cancel();
                run.await
            }
            outcome = &mut run => outcome,
        };
        let cancelled = cancellation.is_cancelled();
        let runtime_status = if cancelled {
            ScriptTriggerRuntimeStatus::Stopped
        } else {
            match &outcome {
                Ok(outcome) => match script_outcome_disposition(outcome) {
                    ScriptOutcomeDisposition::Failure => ScriptTriggerRuntimeStatus::Error,
                    ScriptOutcomeDisposition::Trigger | ScriptOutcomeDisposition::Skip => {
                        ScriptTriggerRuntimeStatus::Stopped
                    }
                },
                Err(error) if error.code == "TRIGGER_SCRIPT_CANCELLED" => {
                    ScriptTriggerRuntimeStatus::Stopped
                }
                Err(_) => ScriptTriggerRuntimeStatus::Error,
            }
        };
        self.script_runtime
            .finish(&trigger.session_trigger_id, generation, runtime_status);
        self.unregister_script_run(&trigger.session_trigger_id, &cancellation);
        if cancelled {
            return Err(script_cancelled_error());
        }
        outcome
    }

    pub fn cancel_inactive_scripts(&self, active_session_trigger_ids: &HashSet<String>) {
        let runs = self
            .script_runs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for (session_trigger_id, cancellations) in runs.iter() {
            if active_session_trigger_ids.contains(session_trigger_id) {
                continue;
            }
            for cancellation in cancellations {
                cancellation.cancel();
            }
        }
    }

    fn register_script_run(&self, session_trigger_id: &str, cancellation: Arc<ScriptCancellation>) {
        self.script_runs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .entry(session_trigger_id.to_string())
            .or_default()
            .push(cancellation);
    }

    fn unregister_script_run(
        &self,
        session_trigger_id: &str,
        cancellation: &Arc<ScriptCancellation>,
    ) {
        let mut runs = self
            .script_runs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(active) = runs.get_mut(session_trigger_id) {
            active.retain(|entry| !Arc::ptr_eq(entry, cancellation));
            if active.is_empty() {
                runs.remove(session_trigger_id);
            }
        }
        self.script_runs_changed.notify_waiters();
    }

    fn abort_all_scripts(&self) {
        let runs = self
            .script_runs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for cancellations in runs.values() {
            for cancellation in cancellations {
                cancellation.cancel();
            }
        }
    }
}

fn script_cancelled_error() -> ScriptRunError {
    ScriptRunError {
        code: "TRIGGER_SCRIPT_CANCELLED",
        status_code: 409,
        message: "Script execution was cancelled.".to_string(),
    }
}

pub fn render_prompt(
    template: &str,
    config: &TriggerConfig,
    event_type: TriggerEventType,
    event_summary: &str,
) -> String {
    template
        .replace("{{trigger.configHash}}", &config.config_hash)
        .replace("{{trigger.name}}", &config.name)
        .replace("{{event.type}}", trigger_event_type_name(event_type))
        .replace("{{event.summary}}", event_summary)
}

pub fn render_session_prompt(
    template: &str,
    trigger: &SessionTrigger,
    event_type: SessionTriggerEventType,
    event_summary: &str,
) -> String {
    template
        .replace("{{trigger.configHash}}", &trigger.definition_hash)
        .replace("{{trigger.sessionTriggerId}}", &trigger.session_trigger_id)
        .replace("{{trigger.name}}", &trigger.name)
        .replace(
            "{{event.type}}",
            session_trigger_event_type_name(event_type),
        )
        .replace("{{event.summary}}", event_summary)
}

pub fn session_trigger_event_type_name(value: SessionTriggerEventType) -> &'static str {
    match value {
        SessionTriggerEventType::Manual => "manual",
        SessionTriggerEventType::Schedule => "schedule",
        SessionTriggerEventType::FileChange => "file-change",
        SessionTriggerEventType::AiSession => "ai-session",
        SessionTriggerEventType::Script => "script",
    }
}

fn result_message_id(
    result: &controlled_instance_ai_session::AiSessionActionResult,
) -> Option<String> {
    if let Some(queue_id) = result.action.queue_id.as_deref() {
        return result
            .session
            .queue
            .items
            .iter()
            .find(|item| item.get("id").and_then(Value::as_str) == Some(queue_id))
            .and_then(|item| item.get("messageId"))
            .and_then(Value::as_str)
            .map(str::to_string);
    }
    result
        .session
        .turns
        .as_deref()?
        .last()?
        .get("userMessages")?
        .as_array()?
        .last()?
        .get("id")?
        .as_str()
        .map(str::to_string)
}

fn trigger_action_result(result: &controlled_instance_ai_session::AiSessionActionResult) -> Value {
    let mut object = Map::new();
    object.insert(
        "session".to_string(),
        serde_json::to_value(&result.session).unwrap_or(Value::Null),
    );
    object.insert(
        "provider".to_string(),
        Value::String(result.provider.clone()),
    );
    object.insert(
        "action".to_string(),
        Value::String(result.action.action.clone()),
    );
    for (key, value) in [
        ("decision", result.action.decision.as_ref()),
        ("turnId", result.action.turn_id.as_ref()),
        ("providerTurnId", result.action.provider_turn_id.as_ref()),
        ("queueId", result.action.queue_id.as_ref()),
    ] {
        if let Some(value) = value {
            object.insert(key.to_string(), Value::String(value.clone()));
        }
    }
    Value::Object(object)
}

pub fn trigger_event_type_name(value: TriggerEventType) -> &'static str {
    match value {
        TriggerEventType::Manual => "manual",
        TriggerEventType::Schedule => "schedule",
        TriggerEventType::FileChange => "file-change",
        TriggerEventType::AiSession => "ai-session",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use controlled_instance_ai_session::{AiSession, AiSessionActionResult, ProviderAction};
    use serde_json::json;

    #[test]
    fn prompt_rendering_replaces_placeholders_in_node_order() {
        let config: TriggerConfig = serde_json::from_value(json!({
            "configHash": "trg_12345678",
            "name": "{{event.type}} watcher",
            "source": { "type": "schedule", "scheduleKind": "interval", "intervalMs": 1000 },
            "action": { "promptTemplate": "ignored" },
            "policy": { "maxConcurrentRuns": 1, "whenBusy": "skip" },
            "createdAt": "2026-11-02T00:00:00.000Z",
            "updatedAt": "2026-11-02T00:00:00.000Z"
        }))
        .expect("config");
        assert_eq!(
            render_prompt(
                "{{trigger.configHash}} {{trigger.name}} {{event.type}} {{event.summary}}",
                &config,
                TriggerEventType::Manual,
                "summary"
            ),
            "trg_12345678 manual watcher manual summary"
        );
    }

    #[test]
    fn action_result_matches_the_node_shape_and_omits_absent_optional_fields() {
        let session: AiSession = serde_json::from_value(json!({
            "id": "session-trigger",
            "agent": "codex",
            "creationSource": "ai-session",
            "status": "idle",
            "phase": "unknown",
            "startedAt": "2026-11-02T00:00:00.000Z",
            "updatedAt": "2026-11-02T00:00:00.000Z"
        }))
        .expect("session");
        let complete = trigger_action_result(&AiSessionActionResult {
            session: session.clone(),
            provider: "codex".to_string(),
            action: ProviderAction {
                action: "approval".to_string(),
                turn_id: Some("turn-1".to_string()),
                provider_turn_id: Some("provider-turn-1".to_string()),
                decision: Some("allow".to_string()),
                queue_id: Some("queue-1".to_string()),
                completion_text: None,
            },
        });
        assert_eq!(complete["decision"], "allow");
        assert_eq!(complete["turnId"], "turn-1");
        assert_eq!(complete["providerTurnId"], "provider-turn-1");
        assert_eq!(complete["queueId"], "queue-1");

        let minimal = trigger_action_result(&AiSessionActionResult {
            session,
            provider: "codex".to_string(),
            action: ProviderAction::simple("interrupt"),
        });
        let keys = minimal
            .as_object()
            .expect("object")
            .keys()
            .collect::<Vec<_>>();
        assert_eq!(keys.len(), 3);
        assert!(keys.contains(&&"action".to_string()));
        assert!(keys.contains(&&"provider".to_string()));
        assert!(keys.contains(&&"session".to_string()));
    }
}

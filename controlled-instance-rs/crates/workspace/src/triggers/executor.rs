use super::{
    script_runner::{
        run_script_source_with_hooks, script_outcome_disposition, script_outcome_summary,
        ScriptCancellation, ScriptOutcomeDisposition, ScriptRunError, ScriptRunHooks,
        ScriptRunOutcome, SCRIPT_SILENT_EXIT_CODE,
    },
    script_runtime::{ScriptRuntimePublisher, ScriptRuntimeTracker},
    script_source::workspace_root_from_env,
    session_store::{
        SchedulePendingInput, SessionTriggerPendingEvent, SessionTriggerStore,
        SessionTriggerStoreError,
    },
    store::{TriggerStore, TriggerStoreError},
};
use controlled_instance_ai_session::{
    normalize_ai_session_message_trigger, AiSessionController, AiSessionMessageDeliveryState,
    AiSessionMessageInput, ProviderError, ProviderMessageInput, TriggerDispatchGate,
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

#[derive(Debug, Clone)]
pub struct SessionTriggerExecutionInput {
    pub trigger: SessionTrigger,
    pub event_type: SessionTriggerEventType,
    pub event_key: Option<String>,
    pub event_summary: Option<String>,
    pub prompt_override: Option<String>,
    pub source_event_id: Option<String>,
    pub source_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum SessionTriggerAutomaticOutcome {
    Run(SessionTriggerExecutionResult),
    Skipped {
        trigger: SessionTrigger,
        run: SessionTriggerRun,
    },
    Pending {
        trigger: SessionTrigger,
        pending: SessionTriggerPendingEvent,
        merged: bool,
    },
    Duplicate {
        trigger: SessionTrigger,
    },
    Ignored,
}

#[derive(Debug, Clone, PartialEq)]
pub enum SessionTriggerManualOutcome {
    Run(SessionTriggerExecutionResult),
    Skipped {
        trigger: SessionTrigger,
        run: SessionTriggerRun,
    },
    Deferred {
        trigger: SessionTrigger,
        since: String,
        updated_at: String,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub enum SessionTriggerPendingOutcome {
    Run(SessionTriggerExecutionResult),
    Pending {
        trigger: SessionTrigger,
        pending: SessionTriggerPendingEvent,
    },
    Ignored,
}

#[derive(Debug, Error)]
#[error("{message}")]
pub struct SessionTriggerExecutionError {
    pub code: String,
    pub status_code: u16,
    pub message: String,
    pub trigger: Option<SessionTrigger>,
    pub run: Option<SessionTriggerRun>,
    pub interrupted_runs: Vec<(SessionTrigger, SessionTriggerRun)>,
    pub removed_triggers: Vec<SessionTrigger>,
}

impl SessionTriggerExecutionError {
    fn new(code: impl Into<String>, status_code: u16, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            status_code,
            message: message.into(),
            trigger: None,
            run: None,
            interrupted_runs: Vec::new(),
            removed_triggers: Vec::new(),
        }
    }

    fn store(error: SessionTriggerStoreError) -> Self {
        Self {
            code: error.code().to_string(),
            status_code: error.status_code(),
            message: error.to_string(),
            trigger: None,
            run: None,
            interrupted_runs: Vec::new(),
            removed_triggers: Vec::new(),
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
            interrupted_runs: Vec::new(),
            removed_triggers: Vec::new(),
        }
    }

    fn with_cleanup(
        mut self,
        interrupted_runs: Vec<(SessionTrigger, SessionTriggerRun)>,
        removed_triggers: Vec<SessionTrigger>,
    ) -> Self {
        self.interrupted_runs = interrupted_runs;
        self.removed_triggers = removed_triggers;
        self
    }
}

#[derive(Debug, Clone)]
struct DispatchPayload {
    event_type: SessionTriggerEventType,
    event_key: Option<String>,
    source_event_id: Option<String>,
    source_cursor: Option<String>,
    event_summary: Option<String>,
    prompt_override: Option<String>,
    script_failure: Option<String>,
    automatic: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DispatchMode {
    Start,
    Steer,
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
    trigger_lanes: Mutex<HashMap<String, std::sync::Weak<tokio::sync::Mutex<()>>>>,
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
            trigger_lanes: Mutex::new(HashMap::new()),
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
        let (_, trigger) = self.require_session_trigger(session_trigger_id)?;
        let outcome = self
            .execute_session_trigger_manual(
                SessionTriggerExecutionInput {
                    trigger,
                    event_type,
                    event_key: None,
                    event_summary,
                    prompt_override,
                    source_event_id,
                    source_cursor,
                },
                false,
                true,
            )
            .await?;
        match outcome {
            SessionTriggerManualOutcome::Run(result) => Ok(result),
            SessionTriggerManualOutcome::Skipped { trigger, run } => {
                Ok(SessionTriggerExecutionResult {
                    trigger,
                    run,
                    result: Value::Null,
                })
            }
            SessionTriggerManualOutcome::Deferred { .. } => Err(SessionTriggerExecutionError::new(
                "TRIGGER_SESSION_RUN_BUSY",
                409,
                "The target AI session is busy. Retry or explicitly request deferWhileBusy.",
            )),
        }
    }

    pub async fn execute_session_trigger_automatic(
        &self,
        input: SessionTriggerExecutionInput,
        allow_pending_dispatch: bool,
    ) -> Result<SessionTriggerAutomaticOutcome, SessionTriggerExecutionError> {
        let _lane = self
            .lock_trigger_lane(&input.trigger.session_trigger_id)
            .await;
        self.execute_session_trigger_automatic_in_lane(input, allow_pending_dispatch)
            .await
    }

    pub async fn execute_session_trigger_manual(
        &self,
        input: SessionTriggerExecutionInput,
        defer_while_busy: bool,
        legacy_v1: bool,
    ) -> Result<SessionTriggerManualOutcome, SessionTriggerExecutionError> {
        let _lane = self
            .lock_trigger_lane(&input.trigger.session_trigger_id)
            .await;
        self.execute_session_trigger_manual_in_lane(input, defer_while_busy, legacy_v1)
            .await
    }

    pub async fn dispatch_session_trigger_pending(
        &self,
        session_trigger_id: &str,
    ) -> Result<SessionTriggerPendingOutcome, SessionTriggerExecutionError> {
        let _lane = self.lock_trigger_lane(session_trigger_id).await;
        let (store, _) = self.require_session_trigger(session_trigger_id)?;
        self.dispatch_pending_in_lane(store, session_trigger_id)
            .await
    }

    async fn execute_session_trigger_automatic_in_lane(
        &self,
        input: SessionTriggerExecutionInput,
        allow_pending_dispatch: bool,
    ) -> Result<SessionTriggerAutomaticOutcome, SessionTriggerExecutionError> {
        if self.is_draining() {
            return Err(SessionTriggerExecutionError::new(
                "TRIGGER_RUNTIME_DRAINING",
                400,
                "Triggers are unavailable while the controlled instance is draining for a runtime update.",
            ));
        }
        let store = self.require_session_store()?;
        let session_trigger_id = input.trigger.session_trigger_id.clone();
        let mut trigger = self.require_session_trigger(&session_trigger_id)?.1;
        let managed_script = matches!(
            &trigger.source,
            TriggerSourceV2::Script(source) if source.run_with_instance == Some(true)
        ) && input.event_type == SessionTriggerEventType::Script;
        if managed_script && !trigger.is_runnable() {
            return Err(SessionTriggerExecutionError::new(
                "TRIGGER_SCRIPT_CANCELLED",
                409,
                "Script execution was cancelled.",
            ));
        }
        trigger = store
            .require_admissible_trigger(&session_trigger_id)
            .map_err(SessionTriggerExecutionError::store)?;

        if self.cooldown_active(&store, &trigger)? {
            return self
                .record_skip(
                    &store,
                    &trigger,
                    DispatchPayload {
                        event_type: input.event_type,
                        event_key: input.event_key,
                        source_event_id: input.source_event_id,
                        source_cursor: input.source_cursor,
                        event_summary: input.event_summary,
                        prompt_override: input.prompt_override,
                        script_failure: None,
                        automatic: true,
                    },
                    "cooldown",
                )
                .map(|(trigger, run)| SessionTriggerAutomaticOutcome::Skipped { trigger, run });
        }

        let mut event_summary = input.event_summary.clone();
        let mut script_failure = None;
        if input.event_type == SessionTriggerEventType::Script {
            if let TriggerSourceV2::Script(source) = &trigger.source {
                match self.observe_script(&store, &trigger, source).await {
                    Ok(outcome) => match script_outcome_disposition(&outcome) {
                        ScriptOutcomeDisposition::Skip => {
                            let reason = format!(
                                "Script exited with code {}; notification skipped.",
                                outcome.exit_code.unwrap_or(SCRIPT_SILENT_EXIT_CODE)
                            );
                            return self.record_script_outcome_skip(
                                &store,
                                &trigger,
                                &SessionTriggerExecutionInput {
                                    event_key: input.event_key,
                                    source_event_id: input.source_event_id,
                                    source_cursor: input.source_cursor,
                                    ..input
                                },
                                &reason,
                            );
                        }
                        disposition => {
                            let summary = script_outcome_summary(&outcome);
                            event_summary = Some(summary.clone());
                            if disposition == ScriptOutcomeDisposition::Failure {
                                script_failure = Some(summary);
                            }
                        }
                    },
                    Err(error) if error.code == "TRIGGER_SCRIPT_CANCELLED" => {
                        return Err(SessionTriggerExecutionError::new(
                            error.code,
                            error.status_code,
                            error.message,
                        ));
                    }
                    Err(error) => {
                        let summary =
                            format!("Script failed before triggering:\n{}", error.message);
                        event_summary = Some(summary.clone());
                        script_failure = Some(summary);
                    }
                }
                trigger = store
                    .require_admissible_trigger(&session_trigger_id)
                    .map_err(SessionTriggerExecutionError::store)?;
            }
        }

        let payload = DispatchPayload {
            event_type: input.event_type,
            event_key: input.event_key,
            source_event_id: input.source_event_id,
            source_cursor: input.source_cursor,
            event_summary,
            prompt_override: input.prompt_override,
            script_failure,
            automatic: true,
        };

        let target_session_id = trigger.target.ai_session_id.clone();
        let store_for_gate = store.clone();
        let inner = self
            .ai_sessions
            .with_trigger_dispatch_gate(&target_session_id, move |mut gate| async move {
                let current = store_for_gate
                    .require_admissible_trigger(&session_trigger_id)
                    .map_err(SessionTriggerExecutionError::store)?;
                match current.policy.when_busy {
                    TriggerWhenBusy::Queue => {
                        let scheduled = store_for_gate
                            .schedule_pending(SchedulePendingInput {
                                session_trigger_id: session_trigger_id.clone(),
                                event_type: payload.event_type,
                                event_key: payload.event_key.clone(),
                                source_event_id: payload.source_event_id.clone(),
                                source_cursor: payload.source_cursor.clone(),
                                event_summary: payload.event_summary.clone(),
                                prompt_override: payload.prompt_override.clone(),
                                script_failure: payload.script_failure.clone(),
                                automatic: true,
                            })
                            .map_err(SessionTriggerExecutionError::store)?;
                        if scheduled.duplicate {
                            return Ok(SessionTriggerAutomaticOutcome::Duplicate {
                                trigger: scheduled.trigger,
                            });
                        }
                        if !allow_pending_dispatch || gate.busy() || gate.has_pending_user_queue() {
                            return Ok(SessionTriggerAutomaticOutcome::Pending {
                                trigger: scheduled.trigger,
                                pending: scheduled.pending,
                                merged: scheduled.merged,
                            });
                        }
                        match dispatch_pending_inside_gate(&store_for_gate, &mut gate, current)
                            .await?
                        {
                            SessionTriggerPendingOutcome::Run(result) => {
                                Ok(SessionTriggerAutomaticOutcome::Run(result))
                            }
                            SessionTriggerPendingOutcome::Pending { trigger, pending } => {
                                Ok(SessionTriggerAutomaticOutcome::Pending {
                                    trigger,
                                    pending,
                                    merged: scheduled.merged,
                                })
                            }
                            SessionTriggerPendingOutcome::Ignored => {
                                Ok(SessionTriggerAutomaticOutcome::Ignored)
                            }
                        }
                    }
                    TriggerWhenBusy::Skip if gate.busy() => {
                        let (trigger, run) = record_session_skip_in_store(
                            &store_for_gate,
                            &current,
                            &payload,
                            "session-busy",
                        )?;
                        Ok(SessionTriggerAutomaticOutcome::Skipped { trigger, run })
                    }
                    TriggerWhenBusy::Skip => reserve_and_dispatch_in_gate(
                        &store_for_gate,
                        &mut gate,
                        current,
                        payload,
                        DispatchMode::Start,
                    )
                    .await
                    .map(SessionTriggerAutomaticOutcome::Run),
                    TriggerWhenBusy::Steer if gate.busy() => reserve_and_dispatch_in_gate(
                        &store_for_gate,
                        &mut gate,
                        current,
                        payload,
                        DispatchMode::Steer,
                    )
                    .await
                    .map(SessionTriggerAutomaticOutcome::Run),
                    TriggerWhenBusy::Steer => reserve_and_dispatch_in_gate(
                        &store_for_gate,
                        &mut gate,
                        current,
                        payload,
                        DispatchMode::Start,
                    )
                    .await
                    .map(SessionTriggerAutomaticOutcome::Run),
                }
            })
            .await;
        match inner {
            Ok(Ok(outcome)) => Ok(outcome),
            Ok(Err(error)) => Err(error),
            Err(error) => {
                Err(self.handle_dispatch_gate_session_error(&store, &target_session_id, error))
            }
        }
    }

    async fn execute_session_trigger_manual_in_lane(
        &self,
        input: SessionTriggerExecutionInput,
        defer_while_busy: bool,
        legacy_v1: bool,
    ) -> Result<SessionTriggerManualOutcome, SessionTriggerExecutionError> {
        if self.is_draining() {
            return Err(SessionTriggerExecutionError::new(
                "TRIGGER_RUNTIME_DRAINING",
                400,
                "Triggers are unavailable while the controlled instance is draining for a runtime update.",
            ));
        }
        let store = self.require_session_store()?;
        let session_trigger_id = input.trigger.session_trigger_id.clone();
        let trigger = store
            .get_session_trigger(&session_trigger_id)
            .map_err(SessionTriggerExecutionError::store)?
            .ok_or_else(session_trigger_not_found)?;
        let trigger = store
            .require_admissible_trigger(&trigger.session_trigger_id)
            .map_err(SessionTriggerExecutionError::store)?;
        let payload = DispatchPayload {
            event_type: input.event_type,
            event_key: input.event_key,
            source_event_id: input.source_event_id,
            source_cursor: input.source_cursor,
            event_summary: input.event_summary,
            prompt_override: input.prompt_override,
            script_failure: None,
            automatic: false,
        };
        let target_session_id = trigger.target.ai_session_id.clone();
        let store_for_gate = store.clone();
        let allow_defer = defer_while_busy && !legacy_v1;
        let inner = self
            .ai_sessions
            .with_trigger_dispatch_gate(&target_session_id, move |mut gate| async move {
                let current = store_for_gate
                    .require_admissible_trigger(&session_trigger_id)
                    .map_err(SessionTriggerExecutionError::store)?;
                match current.policy.when_busy {
                    TriggerWhenBusy::Queue if gate.busy() || gate.has_pending_user_queue() => {
                        if allow_defer {
                            let scheduled = store_for_gate
                                .schedule_pending(SchedulePendingInput {
                                    session_trigger_id: current.session_trigger_id.clone(),
                                    event_type: payload.event_type,
                                    event_key: payload.event_key.clone(),
                                    source_event_id: payload.source_event_id.clone(),
                                    source_cursor: payload.source_cursor.clone(),
                                    event_summary: payload.event_summary.clone(),
                                    prompt_override: payload.prompt_override.clone(),
                                    script_failure: None,
                                    automatic: false,
                                })
                                .map_err(SessionTriggerExecutionError::store)?;
                            Ok(SessionTriggerManualOutcome::Deferred {
                                trigger: scheduled.trigger,
                                since: scheduled.pending.since,
                                updated_at: scheduled.pending.updated_at,
                            })
                        } else {
                            Err(session_busy_error())
                        }
                    }
                    TriggerWhenBusy::Queue
                        if store_for_gate
                            .has_pending(&session_trigger_id)
                            .map_err(SessionTriggerExecutionError::store)? =>
                    {
                        store_for_gate
                            .schedule_pending(SchedulePendingInput {
                                session_trigger_id: current.session_trigger_id.clone(),
                                event_type: payload.event_type,
                                event_key: payload.event_key.clone(),
                                source_event_id: payload.source_event_id.clone(),
                                source_cursor: payload.source_cursor.clone(),
                                event_summary: payload.event_summary.clone(),
                                prompt_override: payload.prompt_override.clone(),
                                script_failure: None,
                                automatic: false,
                            })
                            .map_err(SessionTriggerExecutionError::store)?;
                        match dispatch_pending_inside_gate(&store_for_gate, &mut gate, current)
                            .await?
                        {
                            SessionTriggerPendingOutcome::Run(result) => {
                                Ok(SessionTriggerManualOutcome::Run(result))
                            }
                            _ => Err(session_busy_error()),
                        }
                    }
                    TriggerWhenBusy::Queue => reserve_and_dispatch_in_gate(
                        &store_for_gate,
                        &mut gate,
                        current,
                        payload,
                        DispatchMode::Start,
                    )
                    .await
                    .map(SessionTriggerManualOutcome::Run),
                    TriggerWhenBusy::Skip if gate.busy() => {
                        let (trigger, run) = record_session_skip_in_store(
                            &store_for_gate,
                            &current,
                            &payload,
                            "session-busy",
                        )?;
                        Ok(SessionTriggerManualOutcome::Skipped { trigger, run })
                    }
                    TriggerWhenBusy::Skip => reserve_and_dispatch_in_gate(
                        &store_for_gate,
                        &mut gate,
                        current,
                        payload,
                        DispatchMode::Start,
                    )
                    .await
                    .map(SessionTriggerManualOutcome::Run),
                    TriggerWhenBusy::Steer if gate.busy() => reserve_and_dispatch_in_gate(
                        &store_for_gate,
                        &mut gate,
                        current,
                        payload,
                        DispatchMode::Steer,
                    )
                    .await
                    .map(SessionTriggerManualOutcome::Run),
                    TriggerWhenBusy::Steer => reserve_and_dispatch_in_gate(
                        &store_for_gate,
                        &mut gate,
                        current,
                        payload,
                        DispatchMode::Start,
                    )
                    .await
                    .map(SessionTriggerManualOutcome::Run),
                }
            })
            .await;
        match inner {
            Ok(result) => result,
            Err(error) => {
                Err(self.handle_dispatch_gate_session_error(&store, &target_session_id, error))
            }
        }
    }

    async fn dispatch_pending_in_lane(
        &self,
        store: Arc<SessionTriggerStore>,
        session_trigger_id: &str,
    ) -> Result<SessionTriggerPendingOutcome, SessionTriggerExecutionError> {
        if self.is_draining() {
            return Err(SessionTriggerExecutionError::new(
                "TRIGGER_RUNTIME_DRAINING",
                400,
                "Triggers are unavailable while the controlled instance is draining for a runtime update.",
            ));
        }
        let Some(trigger) = store
            .get_session_trigger(session_trigger_id)
            .map_err(SessionTriggerExecutionError::store)?
        else {
            return Ok(SessionTriggerPendingOutcome::Ignored);
        };
        if !trigger.is_runnable()
            || !store
                .has_pending(session_trigger_id)
                .map_err(SessionTriggerExecutionError::store)?
        {
            return Ok(SessionTriggerPendingOutcome::Ignored);
        }
        let target_session_id = trigger.target.ai_session_id.clone();
        let store_for_gate = store.clone();
        let id = session_trigger_id.to_string();
        let inner = self
            .ai_sessions
            .with_trigger_dispatch_gate(&target_session_id, move |mut gate| async move {
                let Some(current) = store_for_gate
                    .get_session_trigger(&id)
                    .map_err(SessionTriggerExecutionError::store)?
                else {
                    return Ok(SessionTriggerPendingOutcome::Ignored);
                };
                if !current.is_runnable() {
                    return Ok(SessionTriggerPendingOutcome::Ignored);
                }
                let Some(pending) = store_for_gate
                    .get_pending(&id)
                    .map_err(SessionTriggerExecutionError::store)?
                else {
                    return Ok(SessionTriggerPendingOutcome::Ignored);
                };
                if gate.busy() || gate.has_pending_user_queue() {
                    return Ok(SessionTriggerPendingOutcome::Pending {
                        trigger: current,
                        pending,
                    });
                }
                dispatch_pending_inside_gate(&store_for_gate, &mut gate, current).await
            })
            .await;
        match inner {
            Ok(outcome) => outcome,
            Err(error) => {
                Err(self.handle_dispatch_gate_session_error(&store, &target_session_id, error))
            }
        }
    }

    async fn lock_trigger_lane(
        &self,
        session_trigger_id: &str,
    ) -> tokio::sync::OwnedMutexGuard<()> {
        let lane = {
            let mut lanes = self
                .trigger_lanes
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if lanes.len() > 256 {
                lanes.retain(|_, weak| weak.upgrade().is_some());
            }
            match lanes
                .get(session_trigger_id)
                .and_then(std::sync::Weak::upgrade)
            {
                Some(lane) => lane,
                None => {
                    let lane = Arc::new(tokio::sync::Mutex::new(()));
                    lanes.insert(session_trigger_id.to_string(), Arc::downgrade(&lane));
                    lane
                }
            }
        };
        lane.lock_owned().await
    }

    fn require_session_store(
        &self,
    ) -> Result<Arc<SessionTriggerStore>, SessionTriggerExecutionError> {
        self.session_store
            .clone()
            .ok_or_else(session_trigger_not_found)
    }

    fn require_session_trigger(
        &self,
        session_trigger_id: &str,
    ) -> Result<(Arc<SessionTriggerStore>, SessionTrigger), SessionTriggerExecutionError> {
        let store = self.require_session_store()?;
        let trigger = store
            .get_session_trigger(session_trigger_id)
            .map_err(SessionTriggerExecutionError::store)?
            .ok_or_else(session_trigger_not_found)?;
        Ok((store, trigger))
    }

    fn cooldown_active(
        &self,
        store: &SessionTriggerStore,
        trigger: &SessionTrigger,
    ) -> Result<bool, SessionTriggerExecutionError> {
        let Some(cooldown_ms) = trigger.policy.cooldown_ms.filter(|value| *value > 0) else {
            return Ok(false);
        };
        let Some(anchor) = store
            .cooldown_anchor(&trigger.session_trigger_id)
            .map_err(SessionTriggerExecutionError::store)?
        else {
            return Ok(false);
        };
        let Some(anchor) = chrono::DateTime::parse_from_rfc3339(&anchor).ok() else {
            return Ok(false);
        };
        let elapsed = chrono::Utc::now().timestamp_millis() - anchor.timestamp_millis();
        Ok(elapsed < cooldown_ms as i64)
    }

    fn record_skip(
        &self,
        store: &SessionTriggerStore,
        trigger: &SessionTrigger,
        payload: DispatchPayload,
        reason: &str,
    ) -> Result<(SessionTrigger, SessionTriggerRun), SessionTriggerExecutionError> {
        store
            .skip_run_with_key(
                &trigger.session_trigger_id,
                payload.event_type,
                payload.event_summary,
                payload.source_event_id,
                payload.source_cursor,
                payload.event_key,
                reason,
            )
            .map_err(SessionTriggerExecutionError::store)
    }

    fn record_script_outcome_skip(
        &self,
        store: &SessionTriggerStore,
        trigger: &SessionTrigger,
        input: &SessionTriggerExecutionInput,
        reason: &str,
    ) -> Result<SessionTriggerAutomaticOutcome, SessionTriggerExecutionError> {
        let (reserved_trigger, reservation) = store
            .reserve_run_with(
                &trigger.session_trigger_id,
                input.event_type,
                input.event_summary.clone(),
                input.source_event_id.clone(),
                input.source_cursor.clone(),
                input.event_key.clone(),
                true,
            )
            .map_err(SessionTriggerExecutionError::store)?;
        let started = store
            .start_run(&reservation.run_id)
            .map_err(SessionTriggerExecutionError::store)?;
        let (settled_trigger, run) = store
            .settle_run(
                &reservation.run_id,
                SessionTriggerRunStatus::Skipped,
                Some(reason),
                delivery_without_message(&started),
            )
            .map_err(SessionTriggerExecutionError::store)?;
        Ok(SessionTriggerAutomaticOutcome::Skipped {
            trigger: settled_trigger.unwrap_or(reserved_trigger),
            run,
        })
    }

    fn handle_dispatch_gate_session_error(
        &self,
        store: &SessionTriggerStore,
        session_id: &str,
        error: ProviderError,
    ) -> SessionTriggerExecutionError {
        if error.code == "AI_SESSION_NOT_FOUND" {
            let interrupted = store.interrupt_session_runs(session_id).unwrap_or_default();
            let removed = store.session_removed(session_id).unwrap_or_default();
            return SessionTriggerExecutionError::provider(error, None, None)
                .with_cleanup(interrupted, removed);
        }
        SessionTriggerExecutionError::provider(error, None, None)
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

fn session_trigger_not_found() -> SessionTriggerExecutionError {
    SessionTriggerExecutionError::new(
        "TRIGGER_SESSION_TRIGGER_NOT_FOUND",
        404,
        "Session trigger not found.",
    )
}

fn session_busy_error() -> SessionTriggerExecutionError {
    SessionTriggerExecutionError::new(
        "TRIGGER_SESSION_RUN_BUSY",
        409,
        "The target AI session is busy. Retry or explicitly request deferWhileBusy.",
    )
}

fn record_session_skip_in_store(
    store: &SessionTriggerStore,
    trigger: &SessionTrigger,
    payload: &DispatchPayload,
    reason: &str,
) -> Result<(SessionTrigger, SessionTriggerRun), SessionTriggerExecutionError> {
    store
        .skip_run_with_key(
            &trigger.session_trigger_id,
            payload.event_type,
            payload.event_summary.clone(),
            payload.source_event_id.clone(),
            payload.source_cursor.clone(),
            payload.event_key.clone(),
            reason,
        )
        .map_err(SessionTriggerExecutionError::store)
}

async fn dispatch_pending_inside_gate(
    store: &SessionTriggerStore,
    gate: &mut TriggerDispatchGate,
    trigger: SessionTrigger,
) -> Result<SessionTriggerPendingOutcome, SessionTriggerExecutionError> {
    let Some(dispatched) = store
        .dispatch_pending_to_run(&trigger.session_trigger_id)
        .map_err(SessionTriggerExecutionError::store)?
    else {
        return Ok(SessionTriggerPendingOutcome::Ignored);
    };
    let pending = dispatched.pending;
    let payload = DispatchPayload {
        event_type: pending.event_type,
        event_key: pending.event_key,
        source_event_id: pending.source_event_id,
        source_cursor: pending.source_cursor,
        event_summary: pending.event_summary,
        prompt_override: pending.prompt_override,
        script_failure: pending.script_failure,
        automatic: pending.automatic,
    };
    let result = dispatch_reserved_run_in_gate(
        store,
        gate,
        dispatched.trigger,
        dispatched.run,
        DispatchMode::Start,
        payload,
    )
    .await?;
    Ok(SessionTriggerPendingOutcome::Run(result))
}

async fn reserve_and_dispatch_in_gate(
    store: &SessionTriggerStore,
    gate: &mut TriggerDispatchGate,
    trigger: SessionTrigger,
    payload: DispatchPayload,
    mode: DispatchMode,
) -> Result<SessionTriggerExecutionResult, SessionTriggerExecutionError> {
    let (trigger, run) = store
        .reserve_run_with(
            &trigger.session_trigger_id,
            payload.event_type,
            payload.event_summary.clone(),
            payload.source_event_id.clone(),
            payload.source_cursor.clone(),
            payload.event_key.clone(),
            payload.automatic,
        )
        .map_err(SessionTriggerExecutionError::store)?;
    dispatch_reserved_run_in_gate(store, gate, trigger, run, mode, payload).await
}

async fn dispatch_reserved_run_in_gate(
    store: &SessionTriggerStore,
    gate: &mut TriggerDispatchGate,
    trigger: SessionTrigger,
    run: SessionTriggerRun,
    mode: DispatchMode,
    payload: DispatchPayload,
) -> Result<SessionTriggerExecutionResult, SessionTriggerExecutionError> {
    let started = store
        .start_run(&run.run_id)
        .map_err(SessionTriggerExecutionError::store)?;
    let delivery = started.delivery.clone().or_else(|| run.delivery.clone());
    let request_id = delivery
        .as_ref()
        .map(|delivery| delivery.request_id.clone())
        .unwrap_or_default();
    let message_id = delivery
        .as_ref()
        .and_then(|delivery| delivery.message_id.clone());
    let text = payload
        .prompt_override
        .clone()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| {
            render_session_prompt(
                &trigger.action.prompt_template,
                &trigger,
                payload.event_type,
                payload.event_summary.as_deref().unwrap_or_default(),
            )
        });
    let message_trigger = normalize_ai_session_message_trigger(
        &trigger.name,
        ai_session_message_trigger_source_type(payload.event_type),
        Some(&trigger.session_trigger_id),
        payload.event_summary.as_deref(),
    );
    let message = AiSessionMessageInput {
        message: text,
        client_request_id: Some(request_id),
        ..AiSessionMessageInput::default()
    };
    let mut provider_input = ProviderMessageInput::from_wire(&message);
    provider_input.message_id = message_id;
    provider_input.trigger = message_trigger;
    let provider_attempted = mode == DispatchMode::Start || gate.steer_supported();
    let result = match if mode == DispatchMode::Start {
        gate.start(provider_input).await
    } else {
        gate.steer(provider_input).await
    } {
        Ok(result) if result.action.action == "queue" => Err(ProviderError::conflict(
            "TRIGGER_SESSION_QUEUE_FORBIDDEN",
            "Session trigger dispatch must start or steer a turn and cannot enter the AI session queue.",
        )),
        result => result,
    };

    match result {
        Ok(result) => {
            let delivery = delivery.map(|delivery| TriggerDelivery {
                request_id: delivery.request_id,
                message_id: result_message_id(&result).or(delivery.message_id),
                state: TriggerDeliveryState::Written,
            });
            let status = if payload.script_failure.is_some() {
                SessionTriggerRunStatus::Failed
            } else {
                SessionTriggerRunStatus::Completed
            };
            let (settled_trigger, run) = store
                .settle_run(
                    &started.run_id,
                    status,
                    payload.script_failure.as_deref(),
                    delivery,
                )
                .map_err(SessionTriggerExecutionError::store)?;
            Ok(SessionTriggerExecutionResult {
                trigger: settled_trigger.unwrap_or(trigger),
                run,
                result: trigger_action_result(&result),
            })
        }
        Err(error) => {
            if error.code == "AI_SESSION_NOT_FOUND" {
                let (interrupted, removed) =
                    cleanup_missing_session(store, &trigger.target.ai_session_id);
                return Err(SessionTriggerExecutionError::provider(error, None, None)
                    .with_cleanup(interrupted, removed));
            }
            let provider_delivered =
                provider_attempted && error.code != "TRIGGER_SESSION_QUEUE_FORBIDDEN";
            let failed_delivery = if provider_delivered {
                started.delivery.clone().map(|delivery| TriggerDelivery {
                    state: TriggerDeliveryState::Unknown,
                    ..delivery
                })
            } else {
                started.delivery.clone()
            };
            let (settled_trigger, run) = match store.settle_run(
                &started.run_id,
                SessionTriggerRunStatus::Failed,
                Some(&error.message),
                failed_delivery,
            ) {
                Ok(settled) => settled,
                Err(settle_error) if settle_error.code() == "TRIGGER_RUN_NOT_FOUND" => {
                    return Err(SessionTriggerExecutionError::new(
                        "TRIGGER_SESSION_TRIGGER_NOT_FOUND",
                        404,
                        "Receiving AI session was deleted before the run settled.",
                    ));
                }
                Err(settle_error) => {
                    return Err(SessionTriggerExecutionError::store(settle_error));
                }
            };
            Err(SessionTriggerExecutionError::provider(
                error,
                settled_trigger.or(Some(trigger)),
                Some(run),
            ))
        }
    }
}

fn cleanup_missing_session(
    store: &SessionTriggerStore,
    session_id: &str,
) -> (
    Vec<(SessionTrigger, SessionTriggerRun)>,
    Vec<SessionTrigger>,
) {
    let interrupted = match store.interrupt_session_runs(session_id) {
        Ok(interrupted) => interrupted,
        Err(error) => {
            tracing::warn!(%error, %session_id, "failed to interrupt session trigger runs");
            Vec::new()
        }
    };
    let removed = match store.session_removed(session_id) {
        Ok(removed) => removed,
        Err(error) => {
            tracing::warn!(%error, %session_id, "failed to remove session triggers for a missing AI session");
            Vec::new()
        }
    };
    (interrupted, removed)
}

fn delivery_without_message(run: &SessionTriggerRun) -> Option<TriggerDelivery> {
    run.delivery.as_ref().map(|delivery| TriggerDelivery {
        request_id: delivery.request_id.clone(),
        message_id: None,
        state: TriggerDeliveryState::None,
    })
}

fn ai_session_message_trigger_source_type(
    event_type: SessionTriggerEventType,
) -> AiSessionMessageTriggerSourceType {
    match event_type {
        SessionTriggerEventType::Manual => AiSessionMessageTriggerSourceType::Manual,
        SessionTriggerEventType::Schedule => AiSessionMessageTriggerSourceType::Schedule,
        SessionTriggerEventType::FileChange => AiSessionMessageTriggerSourceType::FileChange,
        SessionTriggerEventType::AiSession => AiSessionMessageTriggerSourceType::AiSession,
        SessionTriggerEventType::Script => AiSessionMessageTriggerSourceType::Script,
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

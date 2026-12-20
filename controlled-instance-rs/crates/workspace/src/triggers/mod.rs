mod executor;
mod manager;
mod matcher;
mod schedule;
mod scheduler;
mod script_runner;
mod script_runtime;
mod script_source;
mod session_store;
mod store;

pub use executor::{
    render_prompt, render_session_prompt, session_trigger_event_type_name, trigger_event_type_name,
    SessionTriggerExecutionError, SessionTriggerExecutionInput, SessionTriggerExecutionResult,
    SessionTriggerManualOutcome, TriggerExecuteInput, TriggerExecutionError, TriggerExecutor,
};
pub use manager::{TriggerExecutionEvent, TriggerManager, TriggerPublisher};
pub use matcher::{
    default_ignored, normalize_lexical, path_within, resolve_path, root_within_workspace,
    workspace_relative_path, FileTriggerMatcher,
};
pub use schedule::{delay_until, next_schedule_time, ScheduleError};
pub use scheduler::{
    QueuedExecution, Scheduler, SchedulerSkipReason, SubmitDecision, MAX_QUEUED_PER_TRIGGER,
};
pub use script_runner::{
    run_script_source, run_script_source_with_hooks, script_outcome_summary, ScriptCancellation,
    ScriptOutputLine, ScriptOutputStream, ScriptRunError, ScriptRunHooks, ScriptRunOutcome,
    DEFAULT_SCRIPT_MAX_OUTPUT_BYTES, DEFAULT_SCRIPT_TIMEOUT_MS,
};
pub use script_runtime::{ScriptRuntimePublisher, ScriptRuntimeTracker};
pub use script_source::{
    normalize_script_source, normalize_stored_source, resolve_script_path, workspace_root_from_env,
    ScriptSourceError,
};
pub use session_store::{
    migrate_legacy_trigger_index, project_trigger_v1_index, SessionTriggerSourceRefUpdate,
    SessionTriggerStore, SessionTriggerStoreError, SessionTriggerStoreOptions,
    SessionTriggerUpdateOutcome,
};
pub use store::{
    local_instance_id, normalize_config, normalize_source, sanitize_stored_trigger_index,
    source_matches_ai_session, trigger_config_hash, trigger_entry, trigger_snapshot, TriggerStore,
    TriggerStoreError,
};

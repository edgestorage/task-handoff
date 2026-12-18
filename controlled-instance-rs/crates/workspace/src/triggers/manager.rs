use super::{
    executor::{
        trigger_event_type_name, SessionTriggerExecutionError, SessionTriggerExecutionResult,
        TriggerExecuteInput, TriggerExecutor,
    },
    matcher::{
        default_ignored, resolve_path, root_within_workspace, workspace_relative_path,
        FileTriggerMatcher,
    },
    schedule::{delay_until, next_schedule_time, ScheduleError},
    scheduler::{Scheduler, SchedulerSkipReason, SubmitDecision},
    session_store::{project_trigger_v1_index, SessionTriggerStore},
    store::{local_instance_id, source_matches_ai_session, TriggerStore, TriggerStoreError},
};
use controlled_instance_core::text::cmp_utf16;
use controlled_instance_protocol::{
    AiSessionTimelineItem, AiSessionsSnapshot, SessionTrigger, SessionTriggerEventType,
    SessionTriggerRun, TriggerAiSessionEvent, TriggerAiSessionPhase, TriggerAiSessionStatus,
    TriggerConfig, TriggerDeployment, TriggerEventType, TriggerRunChangedEvent,
    TriggerSessionChange, TriggerSessionChangedEvent, TriggerSource, TriggerSourceEvent,
    TriggerSourceEventKind, TriggerSourceV2,
};
use notify::{
    event::{CreateKind, ModifyKind, RemoveKind, RenameMode},
    Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
};
use serde_json::{Map, Value};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::{sync::mpsc, task::JoinHandle, time::Instant};

pub type TriggerPublisher = Arc<dyn Fn(&str, Value) + Send + Sync>;

const AWAIT_WRITE_FINISH_MAX_STABILITY: Duration = Duration::from_millis(500);
const AWAIT_WRITE_FINISH_POLL_INTERVAL: Duration = Duration::from_millis(50);
const IDLE_WATCH_WAIT: Duration = Duration::from_secs(3_600);

#[derive(Debug, Clone)]
pub struct TriggerExecutionEvent {
    pub config: TriggerConfig,
    pub deployment: TriggerDeployment,
    pub event_type: TriggerEventType,
    pub event_summary: Option<String>,
}

#[derive(Debug, Clone)]
struct SessionTriggerExecutionEvent {
    pub trigger: SessionTrigger,
    pub event_type: SessionTriggerEventType,
    pub event_summary: Option<String>,
    pub source_event_id: Option<String>,
    pub source_cursor: Option<String>,
}

struct WatchHandle {
    _watcher: RecommendedWatcher,
    task: JoinHandle<()>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ObservedFileEvent {
    Add,
    Change,
    Remove,
    RenameAny,
}

#[derive(Debug, Clone)]
struct PendingWrite {
    last_change: Instant,
    previous_size: Option<u64>,
}

#[derive(Debug)]
struct FileChangeBatch {
    debounce: Duration,
    stability_threshold: Duration,
    changed: BTreeSet<String>,
    pending: BTreeMap<String, PendingWrite>,
    materialized: BTreeSet<String>,
    deadline: Option<Instant>,
    poll_at: Option<Instant>,
}

impl FileChangeBatch {
    fn new(debounce_ms: u64) -> Self {
        Self {
            debounce: Duration::from_millis(debounce_ms),
            stability_threshold: Duration::from_millis(debounce_ms)
                .min(AWAIT_WRITE_FINISH_MAX_STABILITY),
            changed: BTreeSet::new(),
            pending: BTreeMap::new(),
            materialized: BTreeSet::new(),
            deadline: None,
            poll_at: None,
        }
    }

    fn observe_write(&mut self, path: String, now: Instant) {
        match self.pending.get_mut(&path) {
            Some(pending) => pending.last_change = now,
            None => {
                self.pending.insert(
                    path,
                    PendingWrite {
                        last_change: now,
                        previous_size: None,
                    },
                );
            }
        }
        if self.poll_at.is_none() {
            self.poll_at = Some(now + AWAIT_WRITE_FINISH_POLL_INTERVAL);
        }
    }

    fn observe_remove(&mut self, path: String, now: Instant) {
        self.pending.remove(&path);
        let was_materialized = self.materialized.remove(&path);
        if was_materialized {
            self.changed.insert(path);
            self.deadline = Some(now + self.debounce);
        }
        if self.pending.is_empty() {
            self.poll_at = None;
        }
    }

    fn pending_paths_due(&mut self, now: Instant) -> Vec<String> {
        if self.pending.is_empty() {
            self.poll_at = None;
            return Vec::new();
        }
        if self.poll_at.is_some_and(|poll_at| poll_at <= now) {
            self.poll_at = Some(now + AWAIT_WRITE_FINISH_POLL_INTERVAL);
            self.pending.keys().cloned().collect()
        } else {
            Vec::new()
        }
    }

    fn poll_path(&mut self, path: &str, size: Option<u64>, now: Instant) {
        let Some(pending) = self.pending.get_mut(path) else {
            return;
        };
        let Some(size) = size else {
            self.pending.remove(path);
            if self.pending.is_empty() {
                self.poll_at = None;
            }
            return;
        };
        if pending
            .previous_size
            .is_some_and(|previous| previous != size)
        {
            pending.last_change = now;
        }
        pending.previous_size = Some(size);
        if now.saturating_duration_since(pending.last_change) >= self.stability_threshold {
            self.pending.remove(path);
            self.changed.insert(path.to_string());
            self.materialized.insert(path.to_string());
            self.deadline = Some(now + self.debounce);
            if self.pending.is_empty() {
                self.poll_at = None;
            }
        }
    }

    fn wait_duration(&self, now: Instant) -> Duration {
        self.deadline
            .into_iter()
            .chain(self.poll_at.filter(|_| !self.pending.is_empty()))
            .min()
            .map(|wake| wake.saturating_duration_since(now))
            .unwrap_or(IDLE_WATCH_WAIT)
    }

    fn take_due(&mut self, now: Instant) -> Option<Vec<String>> {
        if self.deadline.is_none_or(|deadline| deadline > now) {
            return None;
        }
        if !self.pending.is_empty() {
            return None;
        }
        self.deadline = None;
        if self.changed.is_empty() {
            return None;
        }
        let mut changed = std::mem::take(&mut self.changed)
            .into_iter()
            .collect::<Vec<_>>();
        changed.sort_by(|left, right| cmp_utf16(left, right));
        Some(changed)
    }
}

fn seed_materialized_files(
    batch: &mut FileChangeBatch,
    roots: &[PathBuf],
    workspace: &Path,
    matcher: &FileTriggerMatcher,
) {
    let mut directories = roots.to_vec();
    while let Some(directory) = directories.pop() {
        let Ok(entries) = std::fs::read_dir(&directory) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            let Some(relative) = workspace_relative_path(workspace, &path) else {
                continue;
            };
            if file_type.is_dir() {
                if !default_ignored(&format!("{relative}/")) {
                    directories.push(path);
                }
            } else if file_type.is_file() && matcher.matches(&relative).unwrap_or(false) {
                batch.materialized.insert(relative);
            }
        }
    }
}

#[derive(Debug, Clone)]
struct AiSessionState {
    agent: String,
    status: String,
    phase: String,
    story_id: Option<String>,
}

pub struct TriggerManager {
    store: Arc<TriggerStore>,
    executor: Arc<TriggerExecutor>,
    workspace: PathBuf,
    publisher: TriggerPublisher,
    scheduler: Scheduler<TriggerExecutionEvent>,
    session_scheduler: Scheduler<SessionTriggerExecutionEvent>,
    timers: Mutex<HashMap<String, JoinHandle<()>>>,
    session_timers: Mutex<HashMap<String, JoinHandle<()>>>,
    watches: Mutex<HashMap<String, WatchHandle>>,
    previous_ai_sessions: Mutex<HashMap<String, AiSessionState>>,
    session_store: Mutex<Option<Arc<SessionTriggerStore>>>,
    session_recovered: AtomicBool,
    recovering_session_schedules: Mutex<HashSet<String>>,
    started_scripts: Mutex<HashSet<String>>,
    pending_source_events: Mutex<HashSet<String>>,
    restarting: AtomicBool,
    restart_pending: AtomicBool,
}

impl TriggerManager {
    pub fn new(
        store: Arc<TriggerStore>,
        executor: Arc<TriggerExecutor>,
        workspace: impl Into<PathBuf>,
        publish: TriggerPublisher,
    ) -> Arc<Self> {
        let script_publisher = publish.clone();
        executor.set_script_runtime_publisher(Some(Arc::new(move |event| {
            script_publisher(
                "trigger.script-runtime.changed",
                serde_json::to_value(event).unwrap_or(Value::Null),
            );
        })));
        let workspace = workspace.into();
        let workspace = resolve_path(&workspace).unwrap_or(workspace);
        Arc::new(Self {
            store,
            executor,
            workspace,
            publisher: publish,
            scheduler: Scheduler::new(),
            session_scheduler: Scheduler::new(),
            timers: Mutex::new(HashMap::new()),
            session_timers: Mutex::new(HashMap::new()),
            watches: Mutex::new(HashMap::new()),
            previous_ai_sessions: Mutex::new(HashMap::new()),
            session_store: Mutex::new(None),
            session_recovered: AtomicBool::new(false),
            recovering_session_schedules: Mutex::new(HashSet::new()),
            started_scripts: Mutex::new(HashSet::new()),
            pending_source_events: Mutex::new(HashSet::new()),
            restarting: AtomicBool::new(false),
            restart_pending: AtomicBool::new(false),
        })
    }

    pub fn attach_session_store(&self, store: Arc<SessionTriggerStore>) {
        *self
            .session_store
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(store);
    }

    pub fn start(self: &Arc<Self>) -> Result<(), TriggerStoreError> {
        self.stop();
        self.scheduler.start();
        self.session_scheduler.start();
        self.recover_session_triggers();
        self.schedule_unknown_delivery_reconciliation();
        self.reconcile_session_triggers();
        let index = self.store.load()?;
        for deployment in index.deployments.iter().filter(|entry| entry.enabled) {
            if self
                .session_trigger_for_deployment(deployment)
                .is_some_and(|trigger| {
                    matches!(
                        trigger.source,
                        TriggerSourceV2::Trigger(TriggerSource::Schedule { .. })
                    )
                })
            {
                continue;
            }
            let Some(config) = index
                .configs
                .iter()
                .find(|entry| entry.config_hash == deployment.config_hash)
                .cloned()
            else {
                continue;
            };
            match config.source {
                TriggerSource::Schedule { .. } => {
                    self.start_schedule(config, deployment.clone())?;
                }
                TriggerSource::FileChange { .. } => {
                    self.start_file_watch(config, deployment.clone());
                }
                TriggerSource::AiSession { .. } => {}
            }
        }
        if let Some(store) = self.session_store() {
            let triggers = store
                .load()
                .map(|index| index.session_triggers)
                .unwrap_or_default();
            self.sync_session_script_runtimes(&triggers);
            let runnable = triggers
                .into_iter()
                .filter(|trigger| trigger.is_runnable())
                .collect::<Vec<_>>();
            for trigger in runnable {
                match trigger.source {
                    TriggerSourceV2::Trigger(TriggerSource::Schedule { .. }) => {
                        self.start_session_schedule(trigger);
                    }
                    TriggerSourceV2::Script(_) => {
                        self.start_session_script(trigger);
                    }
                    _ => {}
                }
            }
        }
        Ok(())
    }

    pub fn restart(self: &Arc<Self>) -> Result<(), TriggerStoreError> {
        if self.restarting.swap(true, Ordering::SeqCst) {
            self.restart_pending.store(true, Ordering::SeqCst);
            return Ok(());
        }
        loop {
            self.restart_pending.store(false, Ordering::SeqCst);
            let result = self.start();
            if self.restart_pending.swap(false, Ordering::SeqCst) {
                continue;
            }
            self.restarting.store(false, Ordering::SeqCst);
            return result;
        }
    }

    pub fn stop(&self) {
        let queued = self.scheduler.stop();
        let session_queued = self.session_scheduler.stop();
        for (_, task) in self
            .timers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .drain()
        {
            task.abort();
        }
        for (_, task) in self
            .session_timers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .drain()
        {
            task.abort();
        }
        for (_, handle) in self
            .watches
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .drain()
        {
            handle.task.abort();
        }
        for execution in queued {
            self.skip(execution.event, SchedulerSkipReason::SchedulerStopped);
        }
        for execution in session_queued {
            self.record_session_skip(
                &execution.event.trigger,
                execution.event.event_type,
                execution.event.event_summary.clone(),
                SchedulerSkipReason::SchedulerStopped.message(),
                execution.event.source_event_id.clone(),
                execution.event.source_cursor.clone(),
            );
        }
    }

    pub fn set_draining(self: &Arc<Self>, draining: bool) -> Result<(), TriggerStoreError> {
        if draining {
            self.executor.begin_drain();
            self.stop();
            Ok(())
        } else {
            self.executor.end_drain();
            self.start()
        }
    }

    pub async fn wait_for_scripts_to_stop(&self) {
        self.executor.wait_for_scripts_to_stop().await;
    }

    pub fn handle_ai_sessions(self: &Arc<Self>, snapshot: &AiSessionsSnapshot) {
        self.handle_ai_sessions_with_removals(snapshot, &[]);
    }

    pub fn handle_ai_sessions_with_removals(
        self: &Arc<Self>,
        snapshot: &AiSessionsSnapshot,
        removed_session_ids: &[String],
    ) {
        self.handle_session_trigger_removals(removed_session_ids);
        if !removed_session_ids.is_empty() {
            let removed_session_ids = removed_session_ids
                .iter()
                .map(String::as_str)
                .collect::<HashSet<_>>();
            let deployments = self
                .store
                .load()
                .map(|index| {
                    index
                        .deployments
                        .into_iter()
                        .filter(|deployment| {
                            deployment.target.ai_session_id.as_str() != ""
                                && removed_session_ids
                                    .contains(deployment.target.ai_session_id.as_str())
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            if !deployments.is_empty() {
                for deployment in &deployments {
                    if let Err(error) = self
                        .store
                        .delete_deployment(&deployment.config_hash, deployment.key())
                    {
                        tracing::warn!(%error, "failed to remove an authoritative AI session trigger deployment");
                    }
                }
                if let Err(error) = self.restart() {
                    tracing::warn!(%error, "failed to restart triggers after authoritative AI session removal");
                }
                self.publish(
                    "trigger.deployment.pruned",
                    serde_json::json!({ "deployments": deployments }),
                );
                self.publish_index();
            }
        }
        let current = snapshot
            .sessions
            .iter()
            .map(|session| {
                (
                    session.id.clone(),
                    AiSessionState {
                        agent: session.agent.clone(),
                        status: session.status.clone(),
                        phase: session.phase.clone(),
                        story_id: session.story_id.clone(),
                    },
                )
            })
            .collect::<HashMap<_, _>>();
        let previous = self
            .previous_ai_sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let Ok(index) = self.store.load() else {
            return;
        };
        for deployment in index.deployments.iter().filter(|entry| entry.enabled) {
            if self.session_trigger_for_deployment(deployment).is_some() {
                continue;
            }
            let Some(config) = index
                .configs
                .iter()
                .find(|entry| entry.config_hash == deployment.config_hash)
                .cloned()
            else {
                continue;
            };
            if !matches!(config.source, TriggerSource::AiSession { .. }) {
                continue;
            }
            for session in &snapshot.sessions {
                let Some(before) = previous.get(&session.id) else {
                    continue;
                };
                if !source_matches_ai_session(&config.source, session) {
                    continue;
                }
                if before.status == session.status && before.phase == session.phase {
                    continue;
                }
                let summary = format!(
                    "AI session {}: {}/{} -> {}/{}",
                    session.id, before.status, before.phase, session.status, session.phase
                );
                self.submit(TriggerExecutionEvent {
                    config: config.clone(),
                    deployment: deployment.clone(),
                    event_type: TriggerEventType::AiSession,
                    event_summary: Some(summary),
                });
            }
        }
        self.pause_unauthorized_sources(&current, &removed_session_ids);
        if let Some(store) = self.session_store() {
            if let Ok(index) = store.load() {
                let instance_id = store.instance_id().to_string();
                for trigger in index
                    .session_triggers
                    .iter()
                    .filter(|trigger| trigger.is_runnable())
                {
                    let TriggerSourceV2::Trigger(source @ TriggerSource::AiSession { .. }) =
                        &trigger.source
                    else {
                        continue;
                    };
                    if !observes_status(source) {
                        continue;
                    }
                    let source_sessions = match trigger.source_ref.as_ref() {
                        Some(source_ref) if source_ref.instance_id != instance_id => Vec::new(),
                        Some(source_ref) => snapshot
                            .sessions
                            .iter()
                            .filter(|session| session.id == source_ref.session_id)
                            .collect::<Vec<_>>(),
                        None => snapshot.sessions.iter().collect::<Vec<_>>(),
                    };
                    for session in source_sessions {
                        let Some(before) = previous.get(&session.id) else {
                            continue;
                        };
                        if !source_matches_ai_session(source, session) {
                            continue;
                        }
                        if before.status == session.status && before.phase == session.phase {
                            continue;
                        }
                        let summary = format!(
                            "AI session {}: {}/{} -> {}/{}",
                            session.id, before.status, before.phase, session.status, session.phase
                        );
                        self.submit_session(SessionTriggerExecutionEvent {
                            trigger: trigger.clone(),
                            event_type: SessionTriggerEventType::AiSession,
                            event_summary: Some(summary),
                            source_event_id: Some(format!(
                                "{}:{}:{}:{}",
                                session.id, session.status, session.phase, snapshot.updated_at
                            )),
                            source_cursor: Some(snapshot.updated_at.clone()),
                        });
                    }
                }
            }
        }
        *self
            .previous_ai_sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = current;
        self.reconcile_session_triggers();
    }

    pub fn handle_ai_session_timeline_item(
        self: &Arc<Self>,
        source_session_id: &str,
        item: &AiSessionTimelineItem,
        generated_at: &str,
    ) {
        let AiSessionTimelineItem::AiMessage { id, turn_id, .. } = item else {
            return;
        };
        let previous = self
            .previous_ai_sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let Some(source) = previous.get(source_session_id) else {
            return;
        };
        let Some(event_time) = parse_datetime(generated_at) else {
            return;
        };
        let Some(store) = self.session_store() else {
            return;
        };
        let Ok(index) = store.load() else {
            return;
        };
        let instance_id = store.instance_id().to_string();
        for trigger in index
            .session_triggers
            .iter()
            .filter(|trigger| trigger.is_runnable())
        {
            let TriggerSourceV2::Trigger(source_filter @ TriggerSource::AiSession { .. }) =
                &trigger.source
            else {
                continue;
            };
            if !observes_message(source_filter) {
                continue;
            }
            let Some(source_ref) = trigger.source_ref.as_ref() else {
                continue;
            };
            if source_ref.instance_id != instance_id || source_ref.session_id != source_session_id {
                continue;
            }
            if let TriggerSource::AiSession { agent, .. } = source_filter {
                if agent.as_deref().is_some_and(|agent| agent != source.agent) {
                    continue;
                }
            }
            let Some(target) = previous.get(&trigger.target.ai_session_id) else {
                continue;
            };
            if !session_can_read_source(
                &trigger.target.ai_session_id,
                target,
                source_session_id,
                source,
            ) {
                self.pause_session_source(trigger, "TRIGGER_SOURCE_AUTHORIZATION_REVOKED");
                continue;
            }
            let Some(created_at) = parse_datetime(&trigger.created_at) else {
                continue;
            };
            if event_time < created_at {
                continue;
            }
            self.submit_session(SessionTriggerExecutionEvent {
                trigger: trigger.clone(),
                event_type: SessionTriggerEventType::AiSession,
                event_summary: Some(format!(
                    "AI session {source_session_id} completed reply {id} in turn {turn_id}"
                )),
                source_event_id: Some(format!("{source_session_id}:{turn_id}:{id}")),
                source_cursor: Some(format!("{turn_id}:{id}")),
            });
        }
    }

    pub fn handle_cross_instance_source_event(self: &Arc<Self>, input: TriggerSourceEvent) {
        let Some(store) = self.session_store() else {
            return;
        };
        let instance_id = store.instance_id().to_string();
        if input.source_ref.instance_id == instance_id {
            return;
        }
        let Ok(index) = store.load() else {
            return;
        };
        let matching = index
            .session_triggers
            .into_iter()
            .filter(|trigger| {
                trigger.is_runnable()
                    && matches!(
                        trigger.source,
                        TriggerSourceV2::Trigger(TriggerSource::AiSession { .. })
                    )
                    && trigger.source_ref.as_ref().is_some_and(|source_ref| {
                        source_ref.instance_id == input.source_ref.instance_id
                            && source_ref.session_id == input.source_ref.session_id
                    })
            })
            .collect::<Vec<_>>();
        if matching.is_empty() {
            return;
        }
        if input.event_kind == TriggerSourceEventKind::Unavailable {
            let reason = input
                .reason
                .as_deref()
                .unwrap_or("TRIGGER_SOURCE_UNAVAILABLE");
            for trigger in &matching {
                self.pause_session_source(trigger, reason);
            }
            return;
        }
        let Some(event_time) = parse_datetime(&input.generated_at) else {
            return;
        };
        for trigger in matching {
            let Some(target) = self
                .previous_ai_sessions
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .get(&trigger.target.ai_session_id)
                .cloned()
            else {
                continue;
            };
            if target.story_id.is_none() || target.story_id != input.source_story_id {
                self.pause_session_source(&trigger, "TRIGGER_SOURCE_AUTHORIZATION_REVOKED");
                continue;
            }
            let Some(created_at) = parse_datetime(&trigger.created_at) else {
                continue;
            };
            if event_time < created_at {
                continue;
            }
            let TriggerSourceV2::Trigger(source_filter @ TriggerSource::AiSession { .. }) =
                &trigger.source
            else {
                continue;
            };
            match input.event_kind {
                TriggerSourceEventKind::Status => {
                    if !observes_status(source_filter) {
                        continue;
                    }
                    let (Some(previous_status), Some(previous_phase), Some(status), Some(phase)) = (
                        input.previous_status,
                        input.previous_phase,
                        input.status,
                        input.phase,
                    ) else {
                        continue;
                    };
                    if previous_status == status && previous_phase == phase {
                        continue;
                    }
                    if let TriggerSource::AiSession {
                        agent,
                        statuses,
                        phases,
                        ..
                    } = source_filter
                    {
                        if agent
                            .as_deref()
                            .is_some_and(|agent| input.source_agent.as_deref() != Some(agent))
                        {
                            continue;
                        }
                        if statuses
                            .as_ref()
                            .is_some_and(|statuses| !statuses.contains(&status))
                        {
                            continue;
                        }
                        if phases
                            .as_ref()
                            .is_some_and(|phases| !phases.contains(&phase))
                        {
                            continue;
                        }
                    }
                    self.submit_session(SessionTriggerExecutionEvent {
                        trigger,
                        event_type: SessionTriggerEventType::AiSession,
                        event_summary: Some(format!(
                            "AI session {}/{}: {}/{} -> {}/{}",
                            input.source_ref.instance_id,
                            input.source_ref.session_id,
                            trigger_ai_status(previous_status),
                            trigger_ai_phase(previous_phase),
                            trigger_ai_status(status),
                            trigger_ai_phase(phase)
                        )),
                        source_event_id: Some(input.event_id.clone()),
                        source_cursor: input.cursor.clone(),
                    });
                }
                TriggerSourceEventKind::Message => {
                    if !observes_message(source_filter) {
                        continue;
                    }
                    let (Some(turn_id), Some(item_id)) = (&input.turn_id, &input.item_id) else {
                        continue;
                    };
                    if let TriggerSource::AiSession { agent, .. } = source_filter {
                        if agent
                            .as_deref()
                            .is_some_and(|agent| input.source_agent.as_deref() != Some(agent))
                        {
                            continue;
                        }
                    }
                    self.submit_session(SessionTriggerExecutionEvent {
                        trigger,
                        event_type: SessionTriggerEventType::AiSession,
                        event_summary: Some(format!(
                            "AI session {}/{} completed reply {item_id} in turn {turn_id}",
                            input.source_ref.instance_id, input.source_ref.session_id
                        )),
                        source_event_id: Some(input.event_id.clone()),
                        source_cursor: input.cursor.clone(),
                    });
                }
                TriggerSourceEventKind::Unavailable => {}
            }
        }
    }

    fn pause_unauthorized_sources(
        self: &Arc<Self>,
        sessions: &HashMap<String, AiSessionState>,
        removed_session_ids: &[String],
    ) {
        let Some(store) = self.session_store() else {
            return;
        };
        let Ok(index) = store.load() else {
            return;
        };
        let instance_id = store.instance_id().to_string();
        let removed = removed_session_ids
            .iter()
            .map(String::as_str)
            .collect::<HashSet<_>>();
        for trigger in index
            .session_triggers
            .iter()
            .filter(|trigger| trigger.is_runnable())
        {
            let TriggerSourceV2::Trigger(TriggerSource::AiSession { .. }) = &trigger.source else {
                continue;
            };
            let Some(source_ref) = trigger.source_ref.as_ref() else {
                continue;
            };
            if source_ref.instance_id != instance_id {
                continue;
            }
            if removed.contains(source_ref.session_id.as_str()) {
                self.pause_session_source(trigger, "TRIGGER_SOURCE_SESSION_REMOVED");
                continue;
            }
            let (Some(target), Some(source)) = (
                sessions.get(&trigger.target.ai_session_id),
                sessions.get(&source_ref.session_id),
            ) else {
                continue;
            };
            if !session_can_read_source(
                &trigger.target.ai_session_id,
                target,
                &source_ref.session_id,
                source,
            ) {
                self.pause_session_source(trigger, "TRIGGER_SOURCE_AUTHORIZATION_REVOKED");
            }
        }
    }

    fn pause_session_source(&self, trigger: &SessionTrigger, reason: &str) {
        let Some(store) = self.session_store() else {
            return;
        };
        let result = store.update_session_trigger(
            &trigger.session_trigger_id,
            controlled_instance_protocol::SessionTriggerUpdateInput {
                state: Some(controlled_instance_protocol::SessionTriggerState::Paused),
                ..controlled_instance_protocol::SessionTriggerUpdateInput::default()
            },
        );
        let Ok(Some(updated)) = result else {
            return;
        };
        self.sync_session_script_runtimes_from_store();
        self.publish_session_trigger(&updated, TriggerSessionChange::Updated);
        self.publish(
            "trigger.source.unavailable",
            serde_json::json!({
                "instanceId": self.session_instance_id(),
                "sessionId": updated.target.ai_session_id,
                "sessionTriggerId": updated.session_trigger_id,
                "reason": reason,
            }),
        );
    }

    fn start_session_schedule(self: &Arc<Self>, trigger: SessionTrigger) {
        if !trigger.is_runnable() {
            return;
        }
        let TriggerSourceV2::Trigger(source @ TriggerSource::Schedule { .. }) = &trigger.source
        else {
            return;
        };
        let summary = session_schedule_summary(source);
        let now = chrono::Utc::now();
        let due = trigger
            .next_run_at
            .as_deref()
            .and_then(parse_datetime)
            .is_some_and(|next| next <= now);
        if due {
            let should_recover = self
                .recovering_session_schedules
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .insert(trigger.session_trigger_id.clone());
            if should_recover {
                let decision = self.submit_session(SessionTriggerExecutionEvent {
                    trigger: trigger.clone(),
                    event_type: SessionTriggerEventType::Schedule,
                    event_summary: Some(summary),
                    source_event_id: None,
                    source_cursor: None,
                });
                self.recovering_session_schedules
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .remove(&trigger.session_trigger_id);
                if !is_one_shot_session_schedule(source)
                    || matches!(decision, SubmitDecision::Skipped(_))
                {
                    self.schedule_next_session(&trigger.session_trigger_id);
                }
                return;
            }
        }
        self.schedule_next_session(&trigger.session_trigger_id);
    }

    fn start_session_script(self: &Arc<Self>, trigger: SessionTrigger) {
        let TriggerSourceV2::Script(source) = &trigger.source else {
            return;
        };
        if !trigger.is_runnable()
            || (source.run_with_instance != Some(true) && trigger.runs_accepted > 0)
            || !trigger.active_run_ids.is_empty()
        {
            return;
        }
        let should_start = self
            .started_scripts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(trigger.session_trigger_id.clone());
        if !should_start {
            return;
        }
        let decision = self.submit_session(SessionTriggerExecutionEvent {
            trigger: trigger.clone(),
            event_type: SessionTriggerEventType::Script,
            event_summary: Some(format!("Script execution for {}", trigger.name)),
            source_event_id: None,
            source_cursor: None,
        });
        if matches!(decision, SubmitDecision::Skipped(_)) {
            self.started_scripts
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .remove(&trigger.session_trigger_id);
        }
    }

    fn schedule_next_session(self: &Arc<Self>, session_trigger_id: &str) {
        let Some(store) = self.session_store() else {
            return;
        };
        let Some(trigger) = store.get_session_trigger(session_trigger_id).ok().flatten() else {
            return;
        };
        if !trigger.is_runnable() {
            return;
        }
        let TriggerSourceV2::Trigger(source @ TriggerSource::Schedule { .. }) = &trigger.source
        else {
            return;
        };
        let one_shot = is_one_shot_session_schedule(source);
        if one_shot && trigger.runs_accepted > 0 {
            return;
        }
        let now = chrono::Utc::now();
        let anchor = trigger
            .schedule_anchor_at
            .as_deref()
            .and_then(parse_datetime)
            .or_else(|| parse_datetime(&trigger.created_at))
            .unwrap_or(now);
        let next = match next_session_schedule_time(source, now, anchor) {
            Ok(next) => next,
            Err(error) => {
                tracing::warn!(%error, session_trigger_id, "invalid session trigger schedule");
                return;
            }
        };
        let next_iso = next.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        if trigger.next_run_at.as_deref() != Some(next_iso.as_str()) {
            match store.set_next_run_at(session_trigger_id, Some(next_iso.clone())) {
                Ok(Some(updated)) => {
                    self.publish_session_trigger(&updated, TriggerSessionChange::Updated)
                }
                Ok(None) => return,
                Err(error) => {
                    tracing::warn!(%error, "failed to persist the next session trigger run");
                    return;
                }
            }
        }
        let delay = if one_shot && next <= now {
            (next - now)
                .num_milliseconds()
                .max(5_000)
                .try_into()
                .map(std::time::Duration::from_millis)
                .unwrap_or_else(|_| std::time::Duration::from_secs(5))
        } else {
            delay_until(next, now)
        };
        let manager = Arc::downgrade(self);
        let timer_session_trigger_id = session_trigger_id.to_string();
        let timer_next_iso = next_iso;
        let task = tokio::spawn(async move {
            tokio::time::sleep(delay).await;
            let Some(manager) = manager.upgrade() else {
                return;
            };
            let Some(current) = manager.session_store().and_then(|store| {
                store
                    .get_session_trigger(&timer_session_trigger_id)
                    .ok()
                    .flatten()
            }) else {
                return;
            };
            if !current.is_runnable() {
                return;
            }
            let TriggerSourceV2::Trigger(source @ TriggerSource::Schedule { .. }) = &current.source
            else {
                return;
            };
            let summary = session_schedule_summary(source);
            let decision = manager.submit_session(SessionTriggerExecutionEvent {
                trigger: current,
                event_type: SessionTriggerEventType::Schedule,
                event_summary: Some(summary),
                source_event_id: Some(timer_next_iso.clone()),
                source_cursor: Some(timer_next_iso),
            });
            if !one_shot || matches!(decision, SubmitDecision::Skipped(_)) {
                manager.schedule_next_session(&timer_session_trigger_id);
            }
        });
        let mut timers = self
            .session_timers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(previous) = timers.insert(session_trigger_id.to_string(), task) {
            previous.abort();
        }
    }

    fn start_schedule(
        self: &Arc<Self>,
        config: TriggerConfig,
        deployment: TriggerDeployment,
    ) -> Result<(), TriggerStoreError> {
        let key = deployment.key().to_string();
        let manager = Arc::downgrade(self);
        let task = match config.source.clone() {
            TriggerSource::Schedule {
                interval_ms: Some(interval_ms),
                ..
            } if interval_ms > 0 => tokio::spawn(async move {
                let mut interval = interval_schedule(interval_ms);
                interval.tick().await;
                loop {
                    interval.tick().await;
                    let Some(manager) = manager.upgrade() else {
                        break;
                    };
                    manager.submit(TriggerExecutionEvent {
                        config: config.clone(),
                        deployment: deployment.clone(),
                        event_type: TriggerEventType::Schedule,
                        event_summary: Some(format!("Interval {interval_ms}ms")),
                    });
                }
            }),
            source @ TriggerSource::Schedule { .. } => {
                let mut next =
                    next_schedule_time(&source, chrono::Utc::now()).map_err(|error| {
                        TriggerStoreError::Invalid(format!(
                            "Invalid trigger schedule {}: {error}",
                            config.config_hash
                        ))
                    })?;
                tokio::spawn(async move {
                    loop {
                        tokio::time::sleep(delay_until(next, chrono::Utc::now())).await;
                        let Some(manager) = manager.upgrade() else {
                            break;
                        };
                        manager.submit(TriggerExecutionEvent {
                            config: config.clone(),
                            deployment: deployment.clone(),
                            event_type: TriggerEventType::Schedule,
                            event_summary: source.schedule_summary(),
                        });
                        next = match next_schedule_time(&source, chrono::Utc::now()) {
                            Ok(next) => next,
                            Err(error) => {
                                tracing::error!(%error, "trigger schedule became invalid; timer stopped");
                                break;
                            }
                        };
                    }
                })
            }
            _ => return Ok(()),
        };
        self.timers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(key, task);
        Ok(())
    }

    fn start_file_watch(self: &Arc<Self>, config: TriggerConfig, deployment: TriggerDeployment) {
        let TriggerSource::FileChange {
            roots,
            globs,
            ignore,
            debounce_ms,
        } = config.source.clone()
        else {
            return;
        };
        let roots = roots
            .iter()
            .filter_map(|root| root_within_workspace(&self.workspace, root))
            .collect::<Vec<_>>();
        if roots.is_empty() {
            return;
        }
        // notify may report canonical backend paths (for example /private/var) while
        // Node/chokidar keeps the path.resolve root spelling. Translate only at this
        // adapter boundary; root acceptance above remains lexical/pathWithin.
        let root_aliases = roots
            .iter()
            .map(|root| {
                (
                    std::fs::canonicalize(root).unwrap_or_else(|_| root.clone()),
                    root.clone(),
                )
            })
            .collect::<Vec<_>>();
        let matcher = match FileTriggerMatcher::new(&globs, ignore.as_deref().unwrap_or_default()) {
            Ok(matcher) => matcher,
            Err(error) => {
                self.publish_watch_failed(&config, &deployment, &error);
                return;
            }
        };
        let (sender, mut receiver) = mpsc::unbounded_channel();
        let watcher = notify::recommended_watcher(move |event| {
            let _ = sender.send(event);
        });
        let mut watcher = match watcher {
            Ok(watcher) => watcher,
            Err(error) => {
                self.publish_watch_failed(&config, &deployment, &error.to_string());
                return;
            }
        };
        for root in &roots {
            if let Err(error) = watcher.watch(root, RecursiveMode::Recursive) {
                // Node's chokidar reports a per-root watch error and keeps the
                // remaining roots active instead of failing the deployment.
                self.publish_watch_failed(&config, &deployment, &error.to_string());
            }
        }
        let workspace = self.workspace.clone();
        let manager = Arc::downgrade(self);
        let watch_key = deployment.key().to_string();
        let task = tokio::spawn(async move {
            let mut batch = FileChangeBatch::new(debounce_ms);
            seed_materialized_files(&mut batch, &roots, &workspace, &matcher);
            loop {
                let wait = batch.wait_duration(Instant::now());
                match tokio::time::timeout(wait, receiver.recv()).await {
                    Ok(Some(Ok(event))) => {
                        for (path, observed) in observed_file_events(&event) {
                            let path = remap_watched_path(&root_aliases, path);
                            let Some(relative) = workspace_relative_path(&workspace, &path) else {
                                continue;
                            };
                            if path_is_directory(&path).await {
                                continue;
                            }
                            match matcher.matches(&relative) {
                                Ok(true) => {}
                                Ok(false) => continue,
                                Err(error) => {
                                    if let Some(manager) = manager.upgrade() {
                                        manager.publish_watch_failed(&config, &deployment, &error);
                                    }
                                    continue;
                                }
                            }
                            let observed = match observed {
                                ObservedFileEvent::RenameAny => {
                                    if tokio::fs::metadata(&path).await.is_ok() {
                                        ObservedFileEvent::Add
                                    } else {
                                        ObservedFileEvent::Remove
                                    }
                                }
                                observed => observed,
                            };
                            match observed {
                                ObservedFileEvent::Add | ObservedFileEvent::Change => {
                                    batch.observe_write(relative, Instant::now())
                                }
                                ObservedFileEvent::Remove => {
                                    batch.observe_remove(relative, Instant::now())
                                }
                                ObservedFileEvent::RenameAny => {
                                    unreachable!("rename resolved above")
                                }
                            }
                        }
                    }
                    Ok(Some(Err(error))) => {
                        if let Some(manager) = manager.upgrade() {
                            manager.publish_watch_failed(&config, &deployment, &error.to_string());
                        }
                    }
                    Ok(None) => break,
                    Err(_) => {}
                }
                let now = Instant::now();
                for relative in batch.pending_paths_due(now) {
                    let size = tokio::fs::metadata(workspace.join(&relative))
                        .await
                        .ok()
                        .filter(|metadata| metadata.is_file())
                        .map(|metadata| metadata.len());
                    batch.poll_path(&relative, size, Instant::now());
                }
                if let Some(files) = batch.take_due(Instant::now()) {
                    let Some(manager) = manager.upgrade() else {
                        break;
                    };
                    manager.submit(TriggerExecutionEvent {
                        config: config.clone(),
                        deployment: deployment.clone(),
                        event_type: TriggerEventType::FileChange,
                        event_summary: Some(format!("Changed files:\n{}", files.join("\n"))),
                    });
                }
            }
        });
        self.watches
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(
                watch_key,
                WatchHandle {
                    _watcher: watcher,
                    task,
                },
            );
    }

    fn submit(self: &Arc<Self>, event: TriggerExecutionEvent) {
        let key = event.deployment.key().to_string();
        match self
            .scheduler
            .submit(key.clone(), event.clone(), event.config.policy.clone())
        {
            SubmitDecision::Started => self.spawn_execution(key, event),
            SubmitDecision::Queued => {}
            SubmitDecision::Skipped(reason) => self.skip(event, reason),
        }
    }

    fn spawn_execution(self: &Arc<Self>, key: String, event: TriggerExecutionEvent) {
        let manager = self.clone();
        tokio::spawn(async move {
            manager.execute_now(event).await;
            if let Some(next) = manager.scheduler.finish(&key) {
                manager.spawn_execution(key, next.event);
            }
        });
    }

    fn submit_session(self: &Arc<Self>, event: SessionTriggerExecutionEvent) -> SubmitDecision {
        let key = event.trigger.session_trigger_id.clone();
        let pending_key = session_source_event_key(&event);
        if let Some(pending_key) = pending_key.as_ref() {
            let mut pending = self
                .pending_source_events
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if !pending.insert(pending_key.clone()) {
                return SubmitDecision::Queued;
            }
        }
        let decision =
            self.session_scheduler
                .submit(key.clone(), event.clone(), event.trigger.policy.clone());
        match &decision {
            SubmitDecision::Started => self.spawn_session_execution(key, event),
            SubmitDecision::Queued => {}
            SubmitDecision::Skipped(reason) => {
                self.clear_pending_source_event(&event.trigger, event.source_event_id.as_deref());
                self.record_session_skip(
                    &event.trigger,
                    event.event_type,
                    event.event_summary.clone(),
                    reason.message(),
                    event.source_event_id.clone(),
                    event.source_cursor.clone(),
                )
            }
        }
        decision
    }

    fn spawn_session_execution(self: &Arc<Self>, key: String, event: SessionTriggerExecutionEvent) {
        let manager = self.clone();
        let pending_key = session_source_event_key(&event);
        tokio::spawn(async move {
            manager.execute_session_trigger_event(event).await;
            manager.clear_pending_source_event_key(pending_key);
            if let Some(next) = manager.session_scheduler.finish(&key) {
                manager.spawn_session_execution(key, next.event);
            }
        });
    }

    async fn execute_now(&self, event: TriggerExecutionEvent) {
        if let Some(trigger) = self.session_trigger_for_deployment(&event.deployment) {
            self.execute_session_trigger_now(event, trigger).await;
            self.reconcile_session_triggers();
            return;
        }
        let mut started = Map::new();
        started.insert(
            "configHash".to_string(),
            Value::String(event.config.config_hash.clone()),
        );
        if let Some(deployment_id) = event.deployment.deployment_id.clone() {
            started.insert("deploymentId".to_string(), Value::String(deployment_id));
        }
        started.insert(
            "eventType".to_string(),
            Value::String(trigger_event_type_name(event.event_type).to_string()),
        );
        self.publish("trigger.run.started", Value::Object(started));
        match self
            .executor
            .execute(TriggerExecuteInput {
                config: event.config.clone(),
                deployment: event.deployment.clone(),
                event_type: event.event_type,
                event_summary: event.event_summary,
                prompt_override: None,
            })
            .await
        {
            Ok(result) => {
                self.publish(
                    "trigger.run.completed",
                    serde_json::to_value(result).unwrap_or(Value::Null),
                );
            }
            Err(error) => {
                self.publish(
                    "trigger.run.failed",
                    serde_json::json!({
                        "configHash": event.config.config_hash,
                        "error": error.to_string(),
                    }),
                );
            }
        }
        self.publish_index();
    }

    async fn execute_session_trigger_now(
        &self,
        event: TriggerExecutionEvent,
        trigger: SessionTrigger,
    ) {
        self.execute_session_trigger_event(SessionTriggerExecutionEvent {
            trigger,
            event_type: session_event_type(event.event_type),
            event_summary: event.event_summary,
            source_event_id: None,
            source_cursor: None,
        })
        .await;
    }

    async fn execute_session_trigger_event(&self, event: SessionTriggerExecutionEvent) {
        let managed_script = matches!(&event.trigger.source, TriggerSourceV2::Script(source) if source.run_with_instance == Some(true));
        let Some(trigger) = self
            .session_store()
            .and_then(|store| {
                store
                    .get_session_trigger(&event.trigger.session_trigger_id)
                    .ok()
                    .flatten()
            })
            .filter(SessionTrigger::is_runnable)
        else {
            self.started_scripts
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .remove(&event.trigger.session_trigger_id);
            self.reconcile_session_triggers();
            return;
        };
        let event_type = event.event_type;
        let event_summary = event.event_summary.clone();
        let source_event_id = event.source_event_id.clone();
        let source_cursor = event.source_cursor.clone();
        let result = self
            .executor
            .execute_session_trigger(
                &trigger.session_trigger_id,
                event_type,
                event_summary.clone(),
                None,
                source_event_id.clone(),
                source_cursor.clone(),
            )
            .await;
        if !managed_script {
            self.started_scripts
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .remove(&trigger.session_trigger_id);
        }
        if managed_script
            && result
                .as_ref()
                .is_err_and(|error| error.code == "TRIGGER_SCRIPT_CANCELLED")
        {
            self.started_scripts
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .remove(&trigger.session_trigger_id);
            self.reconcile_session_triggers();
            return;
        }
        self.apply_session_trigger_result(
            &trigger,
            event_type,
            event_summary,
            source_event_id,
            source_cursor,
            result,
        );
        self.reconcile_session_triggers();
    }

    fn apply_session_trigger_result(
        &self,
        trigger: &SessionTrigger,
        event_type: SessionTriggerEventType,
        event_summary: Option<String>,
        source_event_id: Option<String>,
        source_cursor: Option<String>,
        result: Result<SessionTriggerExecutionResult, SessionTriggerExecutionError>,
    ) {
        match result {
            Ok(result) => {
                self.publish_session_trigger(&result.trigger, TriggerSessionChange::Updated);
                self.publish_session_run(&result.trigger, &result.run);
            }
            Err(error) => {
                if matches!(
                    error.code.as_str(),
                    "TRIGGER_SESSION_TRIGGER_EXHAUSTED"
                        | "TRIGGER_SESSION_TRIGGER_EXPIRED"
                        | "TRIGGER_SESSION_TRIGGER_INACTIVE"
                ) {
                    self.record_session_skip(
                        trigger,
                        event_type,
                        event_summary,
                        session_skip_reason(&error.code),
                        source_event_id,
                        source_cursor,
                    );
                    return;
                }
                if error.code.as_str() == "TRIGGER_SOURCE_EVENT_DUPLICATE" {
                    return;
                }
                if let (Some(run), Some(current)) = (error.run, error.trigger.clone()) {
                    self.publish_session_run(&current, &run);
                }
                if let Some(current) = self.session_store().and_then(|store| {
                    store
                        .get_session_trigger(&trigger.session_trigger_id)
                        .ok()
                        .flatten()
                }) {
                    self.publish_session_trigger(&current, TriggerSessionChange::Updated);
                }
                self.publish(
                    "trigger.run.failed",
                    serde_json::json!({
                        "instanceId": self.session_instance_id(),
                        "sessionId": trigger.target.ai_session_id,
                        "sessionTriggerId": trigger.session_trigger_id,
                        "error": error.message,
                    }),
                );
            }
        }
    }

    fn skip(&self, event: TriggerExecutionEvent, reason: SchedulerSkipReason) {
        if let Some(trigger) = self.session_trigger_for_deployment(&event.deployment) {
            self.record_session_skip(
                &trigger,
                session_event_type(event.event_type),
                event.event_summary,
                reason.message(),
                None,
                None,
            );
            return;
        }
        if let Err(error) = self.store.skip_run(
            &event.config,
            &event.deployment,
            event.event_type,
            Some(reason.message().to_string()),
        ) {
            tracing::warn!(%error, "failed to persist a skipped trigger run");
        }
        let mut payload = Map::new();
        payload.insert(
            "configHash".to_string(),
            Value::String(event.config.config_hash.clone()),
        );
        if let Some(deployment_id) = event.deployment.deployment_id.clone() {
            payload.insert("deploymentId".to_string(), Value::String(deployment_id));
        }
        payload.insert(
            "reason".to_string(),
            Value::String(reason.as_str().to_string()),
        );
        self.publish("trigger.run.skipped", Value::Object(payload));
    }

    fn session_store(&self) -> Option<Arc<SessionTriggerStore>> {
        self.session_store
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn clear_pending_source_event(&self, trigger: &SessionTrigger, source_event_id: Option<&str>) {
        self.clear_pending_source_event_key(session_source_event_key_parts(
            &trigger.session_trigger_id,
            source_event_id,
        ));
    }

    fn clear_pending_source_event_key(&self, key: Option<String>) {
        let Some(key) = key else {
            return;
        };
        self.pending_source_events
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&key);
    }

    fn session_instance_id(&self) -> String {
        self.session_store()
            .map(|store| store.instance_id().to_string())
            .unwrap_or_else(local_instance_id)
    }

    fn session_trigger_for_deployment(
        &self,
        deployment: &TriggerDeployment,
    ) -> Option<SessionTrigger> {
        let session_trigger_id = deployment.deployment_id.as_deref()?;
        self.session_store()?
            .get_session_trigger(session_trigger_id)
            .ok()
            .flatten()
    }

    fn recover_session_triggers(&self) {
        if self.session_recovered.swap(true, Ordering::SeqCst) {
            return;
        }
        let Some(store) = self.session_store() else {
            return;
        };
        if let Err(error) = store.recover_interrupted_runs() {
            tracing::warn!(%error, "failed to recover interrupted session trigger runs");
        }
    }

    fn schedule_unknown_delivery_reconciliation(self: &Arc<Self>) {
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let manager = self.clone();
        handle.spawn(async move {
            if let Err(error) = manager.reconcile_unknown_deliveries().await {
                tracing::warn!(%error, "failed to reconcile unknown session trigger deliveries");
            }
        });
    }

    pub async fn reconcile_unknown_deliveries(
        &self,
    ) -> Result<
        Vec<(SessionTrigger, SessionTriggerRun)>,
        super::session_store::SessionTriggerStoreError,
    > {
        let reconciled = self.executor.reconcile_unknown_deliveries().await?;
        for (trigger, run) in &reconciled {
            self.publish_session_run(trigger, run);
        }
        Ok(reconciled)
    }

    fn reconcile_session_triggers(&self) {
        let Some(store) = self.session_store() else {
            return;
        };
        let changed = match store.reconcile() {
            Ok(changed) => changed,
            Err(error) => {
                tracing::warn!(%error, "failed to reconcile session trigger lifecycle");
                Vec::new()
            }
        };
        for session_trigger_id in changed {
            if let Ok(Some(trigger)) = store.get_session_trigger(&session_trigger_id) {
                self.publish_session_trigger(&trigger, TriggerSessionChange::Updated);
            }
        }
        match store.cleanup_temporary(None) {
            Ok(removed) => {
                for trigger in removed {
                    self.publish_session_trigger(&trigger, TriggerSessionChange::Removed);
                }
            }
            Err(error) => tracing::warn!(%error, "failed to clean up terminal temporary triggers"),
        }
        self.sync_session_script_runtimes_from_store();
    }

    fn sync_session_script_runtimes_from_store(&self) {
        let Some(store) = self.session_store() else {
            return;
        };
        if let Ok(index) = store.load() {
            self.sync_session_script_runtimes(&index.session_triggers);
        }
    }

    fn sync_session_script_runtimes(&self, triggers: &[SessionTrigger]) {
        let all_session_trigger_ids = triggers
            .iter()
            .map(|trigger| trigger.session_trigger_id.clone())
            .collect::<HashSet<_>>();
        self.executor
            .retain_script_runtimes(&all_session_trigger_ids);
        let active_scripts = triggers
            .iter()
            .filter(|trigger| {
                trigger.is_runnable() && matches!(trigger.source, TriggerSourceV2::Script(_))
            })
            .map(|trigger| trigger.session_trigger_id.clone())
            .collect::<HashSet<_>>();
        self.executor.cancel_inactive_scripts(&active_scripts);
        self.started_scripts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .retain(|id| active_scripts.contains(id));
    }

    fn handle_session_trigger_removals(&self, session_ids: &[String]) {
        if session_ids.is_empty() {
            return;
        }
        let Some(store) = self.session_store() else {
            return;
        };
        for session_id in session_ids {
            match store.interrupt_session_runs(session_id) {
                Ok(interrupted) => {
                    for (trigger, run) in interrupted {
                        self.publish_session_run(&trigger, &run);
                        self.publish_session_trigger(&trigger, TriggerSessionChange::Updated);
                    }
                }
                Err(error) => {
                    tracing::warn!(%error, "failed to interrupt session trigger runs for an authoritative AI session deletion")
                }
            }
            match store.session_removed(session_id) {
                Ok(removed) => {
                    for trigger in removed {
                        self.publish_session_trigger(&trigger, TriggerSessionChange::Removed);
                    }
                }
                Err(error) => {
                    tracing::warn!(%error, "failed to remove session triggers for an authoritative AI session deletion")
                }
            }
        }
    }

    fn record_session_skip(
        &self,
        trigger: &SessionTrigger,
        event_type: SessionTriggerEventType,
        event_summary: Option<String>,
        reason: &str,
        source_event_id: Option<String>,
        source_cursor: Option<String>,
    ) {
        self.clear_pending_source_event(trigger, source_event_id.as_deref());
        let Some(store) = self.session_store() else {
            return;
        };
        match store.skip_run(
            &trigger.session_trigger_id,
            event_type,
            event_summary,
            source_event_id,
            source_cursor,
            reason,
        ) {
            Ok((updated, run)) => {
                self.publish_session_trigger(&updated, TriggerSessionChange::Updated);
                self.publish_session_run(&updated, &run);
            }
            Err(super::session_store::SessionTriggerStoreError::NotFound(_)) => {}
            Err(super::session_store::SessionTriggerStoreError::DuplicateSourceEvent(_)) => {}
            Err(error) => tracing::warn!(%error, "failed to persist a skipped session trigger run"),
        }
    }

    fn publish_session_trigger(&self, trigger: &SessionTrigger, change: TriggerSessionChange) {
        let Some(store) = self.session_store() else {
            return;
        };
        let event = TriggerSessionChangedEvent {
            instance_id: store.instance_id().to_string(),
            session_id: trigger.target.ai_session_id.clone(),
            session_trigger_id: trigger.session_trigger_id.clone(),
            template_id: trigger
                .template_ref
                .as_ref()
                .map(|template| template.template_id.clone()),
            source_ref: trigger.source_ref.clone(),
            revision: store.revision().unwrap_or_default(),
            change,
            state: Some(trigger.state),
            lifecycle: Some(trigger.lifecycle),
            session_active: store
                .has_active_session_triggers(&trigger.target.ai_session_id)
                .ok(),
            max_runs: trigger.max_runs,
            runs_accepted: Some(trigger.runs_accepted),
            expires_at: trigger.expires_at.clone(),
        };
        self.publish(
            "trigger.session.changed",
            serde_json::to_value(event).unwrap_or(Value::Null),
        );
    }

    fn publish_session_run(&self, trigger: &SessionTrigger, run: &SessionTriggerRun) {
        let event = TriggerRunChangedEvent {
            instance_id: run.instance_id.clone(),
            session_id: trigger.target.ai_session_id.clone(),
            session_trigger_id: trigger.session_trigger_id.clone(),
            run_id: run.run_id.clone(),
            revision: self
                .session_store()
                .and_then(|store| store.revision().ok())
                .unwrap_or_default(),
            status: run.status,
            delivery_state: run.delivery.as_ref().map(|delivery| delivery.state),
        };
        self.publish(
            "trigger.run.changed",
            serde_json::to_value(event).unwrap_or(Value::Null),
        );
    }

    fn publish_legacy_session_snapshot(&self) {
        let Some(store) = self.session_store() else {
            return;
        };
        match store.load() {
            Ok(index) => self.publish(
                "trigger.updated",
                serde_json::to_value(project_trigger_v1_index(&index, store.instance_id()))
                    .unwrap_or(Value::Null),
            ),
            Err(error) => tracing::warn!(%error, "failed to publish the legacy trigger projection"),
        }
    }

    fn publish_index(&self) {
        if self.session_store().is_some() {
            self.publish_legacy_session_snapshot();
            return;
        }
        match self.store.load() {
            Ok(index) => self.publish(
                "trigger.updated",
                serde_json::to_value(index).unwrap_or(Value::Null),
            ),
            Err(error) => tracing::warn!(%error, "failed to publish trigger index"),
        }
    }

    fn publish_watch_failed(
        &self,
        config: &TriggerConfig,
        deployment: &TriggerDeployment,
        error: &str,
    ) {
        let mut payload = Map::new();
        payload.insert(
            "configHash".to_string(),
            Value::String(config.config_hash.clone()),
        );
        if let Some(deployment_id) = deployment.deployment_id.clone() {
            payload.insert("deploymentId".to_string(), Value::String(deployment_id));
        }
        payload.insert("error".to_string(), Value::String(error.to_string()));
        self.publish("trigger.watch.failed", Value::Object(payload));
    }

    fn publish(&self, event_type: &str, payload: Value) {
        (self.publisher)(event_type, payload);
    }

    pub fn store(&self) -> &Arc<TriggerStore> {
        &self.store
    }
}

fn session_event_type(event_type: TriggerEventType) -> SessionTriggerEventType {
    match event_type {
        TriggerEventType::Manual => SessionTriggerEventType::Manual,
        TriggerEventType::Schedule => SessionTriggerEventType::Schedule,
        TriggerEventType::FileChange => SessionTriggerEventType::FileChange,
        TriggerEventType::AiSession => SessionTriggerEventType::AiSession,
    }
}

fn observes_status(source: &TriggerSource) -> bool {
    match source {
        TriggerSource::AiSession { events: None, .. } => true,
        TriggerSource::AiSession {
            events: Some(events),
            ..
        } => events.contains(&TriggerAiSessionEvent::Status),
        _ => false,
    }
}

fn session_source_event_key(event: &SessionTriggerExecutionEvent) -> Option<String> {
    session_source_event_key_parts(
        &event.trigger.session_trigger_id,
        event.source_event_id.as_deref(),
    )
}

fn session_source_event_key_parts(
    session_trigger_id: &str,
    source_event_id: Option<&str>,
) -> Option<String> {
    source_event_id.map(|source_event_id| format!("{session_trigger_id}\n{source_event_id}"))
}

fn observes_message(source: &TriggerSource) -> bool {
    match source {
        TriggerSource::AiSession {
            events: Some(events),
            ..
        } => events.contains(&TriggerAiSessionEvent::Message),
        _ => false,
    }
}

fn trigger_ai_status(status: TriggerAiSessionStatus) -> &'static str {
    match status {
        TriggerAiSessionStatus::Running => "running",
        TriggerAiSessionStatus::Waiting => "waiting",
        TriggerAiSessionStatus::Idle => "idle",
        TriggerAiSessionStatus::Failed => "failed",
    }
}

fn trigger_ai_phase(phase: TriggerAiSessionPhase) -> &'static str {
    match phase {
        TriggerAiSessionPhase::Thinking => "thinking",
        TriggerAiSessionPhase::Tool => "tool",
        TriggerAiSessionPhase::Editing => "editing",
        TriggerAiSessionPhase::Approval => "approval",
        TriggerAiSessionPhase::Responding => "responding",
        TriggerAiSessionPhase::Unknown => "unknown",
    }
}

fn session_can_read_source(
    target_id: &str,
    target: &AiSessionState,
    source_id: &str,
    source: &AiSessionState,
) -> bool {
    target_id == source_id
        || matches!(
            (target.story_id.as_deref(), source.story_id.as_deref()),
            (Some(target_story), Some(source_story)) if target_story == source_story
        )
}

fn session_skip_reason(code: &str) -> &'static str {
    match code {
        "TRIGGER_SESSION_TRIGGER_EXHAUSTED" => "Session trigger has no remaining runs.",
        "TRIGGER_SESSION_TRIGGER_EXPIRED" => "Session trigger has expired.",
        "TRIGGER_SESSION_TRIGGER_INACTIVE" => "Session trigger is not active.",
        _ => "Session trigger run was skipped.",
    }
}

fn parse_datetime(value: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    chrono::DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|value| value.with_timezone(&chrono::Utc))
}

fn next_session_schedule_time(
    source: &TriggerSource,
    now: chrono::DateTime<chrono::Utc>,
    anchor: chrono::DateTime<chrono::Utc>,
) -> Result<chrono::DateTime<chrono::Utc>, ScheduleError> {
    if let TriggerSource::Schedule {
        schedule_kind: controlled_instance_protocol::TriggerScheduleKind::Once,
        at,
        ..
    } = source
    {
        return at
            .as_deref()
            .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
            .map(|value| value.with_timezone(&chrono::Utc))
            .ok_or(ScheduleError::InvalidAt);
    }
    if let TriggerSource::Schedule {
        schedule_kind: controlled_instance_protocol::TriggerScheduleKind::Interval,
        interval_ms,
        ..
    } = source
    {
        let interval_ms = interval_ms
            .filter(|value| *value > 0)
            .ok_or(ScheduleError::InvalidInterval)?;
        let interval = interval_ms.min(i64::MAX as u64) as i64;
        let elapsed = (now - anchor).num_milliseconds().max(0);
        let slots = elapsed / interval + 1;
        return Ok(anchor + chrono::Duration::milliseconds(interval.saturating_mul(slots)));
    }
    next_schedule_time(source, now)
}

fn is_one_shot_session_schedule(source: &TriggerSource) -> bool {
    matches!(
        source,
        TriggerSource::Schedule {
            schedule_kind: controlled_instance_protocol::TriggerScheduleKind::Once,
            ..
        }
    )
}

fn session_schedule_summary(source: &TriggerSource) -> String {
    let TriggerSource::Schedule {
        schedule_kind,
        interval_ms,
        time_of_day,
        timezone,
        weekdays,
        at,
    } = source
    else {
        return "Schedule".to_string();
    };
    if *schedule_kind == controlled_instance_protocol::TriggerScheduleKind::Interval {
        return format!("Interval {}ms", interval_ms.unwrap_or_default());
    }
    if *schedule_kind == controlled_instance_protocol::TriggerScheduleKind::Daily {
        return format!(
            "Daily at {} {}",
            time_of_day.as_deref().unwrap_or_default(),
            timezone.as_deref().unwrap_or_default()
        );
    }
    if *schedule_kind == controlled_instance_protocol::TriggerScheduleKind::Once {
        return format!("Once at {}", at.as_deref().unwrap_or_default());
    }
    format!(
        "Weekly on {} at {} {}",
        weekdays
            .as_deref()
            .unwrap_or_default()
            .iter()
            .map(u8::to_string)
            .collect::<Vec<_>>()
            .join(","),
        time_of_day.as_deref().unwrap_or_default(),
        timezone.as_deref().unwrap_or_default()
    )
}

fn observed_file_events(event: &Event) -> Vec<(PathBuf, ObservedFileEvent)> {
    let kind = match &event.kind {
        EventKind::Create(CreateKind::Folder) => return Vec::new(),
        EventKind::Create(_) => ObservedFileEvent::Add,
        EventKind::Modify(ModifyKind::Name(RenameMode::From)) => ObservedFileEvent::Remove,
        EventKind::Modify(ModifyKind::Name(RenameMode::To)) => ObservedFileEvent::Add,
        EventKind::Modify(ModifyKind::Name(RenameMode::Both)) => {
            return event
                .paths
                .iter()
                .enumerate()
                .map(|(index, path)| {
                    (
                        path.clone(),
                        if index == 0 {
                            ObservedFileEvent::Remove
                        } else {
                            ObservedFileEvent::Add
                        },
                    )
                })
                .collect();
        }
        EventKind::Modify(ModifyKind::Name(_)) => ObservedFileEvent::RenameAny,
        EventKind::Modify(_) => ObservedFileEvent::Change,
        EventKind::Remove(RemoveKind::Folder) => return Vec::new(),
        EventKind::Remove(_) => ObservedFileEvent::Remove,
        _ => return Vec::new(),
    };
    event
        .paths
        .iter()
        .cloned()
        .map(|path| (path, kind))
        .collect()
}

fn remap_watched_path(root_aliases: &[(PathBuf, PathBuf)], path: PathBuf) -> PathBuf {
    root_aliases
        .iter()
        .filter(|(physical, _)| path.starts_with(physical))
        .max_by_key(|(physical, _)| physical.components().count())
        .and_then(|(physical, lexical)| {
            path.strip_prefix(physical)
                .ok()
                .map(|relative| lexical.join(relative))
        })
        .unwrap_or(path)
}

fn interval_schedule(interval_ms: u64) -> tokio::time::Interval {
    let mut interval = tokio::time::interval(Duration::from_millis(interval_ms));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    interval
}

async fn path_is_directory(path: &Path) -> bool {
    tokio::fs::metadata(path)
        .await
        .is_ok_and(|metadata| metadata.is_dir())
}

#[cfg(test)]
mod tests {
    use super::*;
    use controlled_instance_ai_session::{
        AiSession, AiSessionControlProvider, AiSessionController,
        AiSessionConversationAttachmentStore, AiSessionRuntime, ProviderAction, ProviderError,
        ProviderMessage,
    };
    use controlled_instance_protocol::{
        AiSessionProviderActions, AiSessionProviderCapability,
        AiSessionProviderTimelineCapabilities, ScriptTriggerSource, ScriptTriggerSourceType,
        SessionTriggerCreateInput, SessionTriggerLifecycle, SessionTriggerRunStatus,
        SessionTriggerUpdateInput, TriggerAction, TriggerCreateInput, TriggerDeliveryState,
        TriggerDeploymentCreateInput, TriggerPolicyInput, TriggerRunStatus, TriggerRuntimeStatus,
        TriggerSourceRef, TriggerTarget,
    };
    use std::{
        path::Path,
        sync::{
            atomic::{AtomicBool, Ordering},
            Mutex as StdMutex,
        },
    };
    use tokio::sync::Notify;

    #[tokio::test]
    async fn interval_schedules_delay_instead_of_bursting_missed_ticks() {
        let interval = interval_schedule(1_000);
        assert_eq!(
            interval.missed_tick_behavior(),
            tokio::time::MissedTickBehavior::Delay
        );
    }

    #[derive(Clone)]
    struct RecordingProvider {
        messages: Arc<StdMutex<Vec<String>>>,
        supports_steering: bool,
    }

    #[async_trait::async_trait]
    impl AiSessionControlProvider for RecordingProvider {
        fn agent(&self) -> &str {
            "codex"
        }

        fn capability(&self) -> AiSessionProviderCapability {
            AiSessionProviderCapability {
                agent: "codex".to_string(),
                actions: AiSessionProviderActions {
                    send: true,
                    steer: self.supports_steering,
                    ..AiSessionProviderActions::default()
                },
                permission_modes: Vec::new(),
                timeline: AiSessionProviderTimelineCapabilities::default(),
                mentions: None,
                model_selection: None,
                reasoning_effort: None,
                hierarchy: None,
            }
        }

        async fn start_message(
            &self,
            _session: &AiSession,
            input: ProviderMessage,
        ) -> Result<ProviderAction, ProviderError> {
            self.messages
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .push(input.message);
            Ok(ProviderAction {
                action: "send".to_string(),
                turn_id: Some("trigger-turn".to_string()),
                provider_turn_id: Some("provider-trigger-turn".to_string()),
                decision: None,
                queue_id: None,
                completion_text: None,
            })
        }

        async fn steer_message(
            &self,
            session: &AiSession,
            input: ProviderMessage,
        ) -> Result<ProviderAction, ProviderError> {
            if !self.supports_steering {
                return Err(ProviderError::new(
                    "AI_SESSION_STEER_UNSUPPORTED",
                    "This provider does not support turn steering.",
                    400,
                ));
            }
            assert_eq!(session.active_turn_id.as_deref(), Some("active-turn"));
            self.messages.lock().unwrap().push(input.message);
            Ok(ProviderAction::simple("steer"))
        }
    }

    #[derive(Clone)]
    struct GatedRecordingProvider {
        messages: Arc<StdMutex<Vec<String>>>,
        gate: Arc<Notify>,
        released: Arc<AtomicBool>,
    }

    #[async_trait::async_trait]
    impl AiSessionControlProvider for GatedRecordingProvider {
        fn agent(&self) -> &str {
            "codex"
        }

        fn capability(&self) -> AiSessionProviderCapability {
            AiSessionProviderCapability {
                agent: "codex".to_string(),
                actions: AiSessionProviderActions {
                    send: true,
                    ..AiSessionProviderActions::default()
                },
                permission_modes: Vec::new(),
                timeline: AiSessionProviderTimelineCapabilities::default(),
                mentions: None,
                model_selection: None,
                reasoning_effort: None,
                hierarchy: None,
            }
        }

        async fn start_message(
            &self,
            _session: &AiSession,
            input: ProviderMessage,
        ) -> Result<ProviderAction, ProviderError> {
            self.messages
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .push(input.message);
            if !self.released.swap(true, Ordering::SeqCst) {
                self.gate.notified().await;
            }
            Ok(ProviderAction {
                action: "send".to_string(),
                turn_id: Some("trigger-turn".to_string()),
                provider_turn_id: Some("provider-trigger-turn".to_string()),
                decision: None,
                queue_id: None,
                completion_text: None,
            })
        }
    }

    struct Fixture {
        _root: tempfile::TempDir,
        store: Arc<TriggerStore>,
        manager: Arc<TriggerManager>,
        controller: Arc<AiSessionController>,
        executor: Arc<TriggerExecutor>,
        messages: Arc<StdMutex<Vec<String>>>,
    }

    struct SessionFixture {
        _root: tempfile::TempDir,
        session_store: Arc<SessionTriggerStore>,
        manager: Arc<TriggerManager>,
        executor: Arc<TriggerExecutor>,
        controller: Arc<AiSessionController>,
        messages: Arc<StdMutex<Vec<String>>>,
    }

    fn session(id: &str) -> AiSession {
        named_session(id, "idle", "unknown")
    }

    fn named_session(id: &str, status: &str, phase: &str) -> AiSession {
        named_session_in_story(id, status, phase, None)
    }

    fn named_session_in_story(
        id: &str,
        status: &str,
        phase: &str,
        story_id: Option<&str>,
    ) -> AiSession {
        let story = story_id
            .map(|story_id| serde_json::json!(story_id))
            .unwrap_or(Value::Null);
        serde_json::from_value(serde_json::json!({
            "id": id,
            "agent": "codex",
            "creationSource": "ai-session",
            "providerSessionId": "provider-thread",
            "title": "Trigger session",
            "cwd": "/workspace",
            "storyId": story,
            "status": status,
            "phase": phase,
            "startedAt": "2026-11-02T00:00:00.000Z",
            "updatedAt": "2026-11-02T00:00:00.000Z"
        }))
        .expect("session")
    }

    fn create_input(source: TriggerSource, target: &str, prompt: &str) -> TriggerCreateInput {
        TriggerCreateInput {
            name: "Trigger".to_string(),
            description: None,
            source,
            action: TriggerAction {
                prompt_template: prompt.to_string(),
            },
            policy: Some(TriggerPolicyInput::default()),
            deployment: Some(TriggerDeploymentCreateInput {
                deployment_id: None,
                origin: None,
                enabled: None,
                target: TriggerTarget::ai_session(target),
                local_name: None,
            }),
        }
    }

    fn session_trigger_input(
        source: TriggerSourceV2,
        target: &str,
        source_ref: Option<TriggerSourceRef>,
        prompt: &str,
    ) -> SessionTriggerCreateInput {
        SessionTriggerCreateInput {
            name: "Session trigger".to_string(),
            description: None,
            source,
            action: TriggerAction {
                prompt_template: prompt.to_string(),
            },
            policy: Some(TriggerPolicyInput::default()),
            target: TriggerTarget::ai_session(target),
            source_ref,
            max_runs: None,
            expires_at: None,
            client_request_id: None,
        }
    }

    fn expected_provider_trigger_message(
        name: &str,
        trigger_id: &str,
        source_type: &str,
        event_summary: Option<&str>,
        prompt: &str,
    ) -> String {
        let mut lines = vec![
            "[Trigger context - application metadata]".to_string(),
            "This message was sent automatically by a TaskHandoff trigger.".to_string(),
            format!("name: {name}"),
            format!("trigger_id: {trigger_id}"),
            format!("source: {source_type}"),
        ];
        if let Some(summary) = event_summary {
            lines.push("event_summary: |".to_string());
            lines.extend(summary.split('\n').map(|line| format!("  {line}")));
        }
        lines.push("[/Trigger context]".to_string());
        format!("{}\n\n{prompt}", lines.join("\n"))
    }

    async fn fixture(workspace: &Path) -> Fixture {
        let root = tempfile::tempdir().expect("tempdir");
        let data = root.path().join("data");
        std::fs::create_dir_all(&data).expect("data");
        let runtime = Arc::new(AiSessionRuntime::new(
            "instance",
            Some(data.join("ai-sessions")),
        ));
        runtime.save(session("ses_0000000000001")).expect("session");
        let attachments = Arc::new(AiSessionConversationAttachmentStore::new(&data));
        let streams = Arc::new(attachments.draft_streams());
        let controller = AiSessionController::new(runtime, attachments, streams, None);
        let messages = Arc::new(StdMutex::new(Vec::new()));
        controller.register_provider(Arc::new(RecordingProvider {
            messages: messages.clone(),
            supports_steering: false,
        }));
        let store = Arc::new(TriggerStore::new(data.join("triggers"), "instance"));
        let executor = Arc::new(TriggerExecutor::new(store.clone(), controller.clone()));
        let manager = TriggerManager::new(
            store.clone(),
            executor.clone(),
            workspace,
            Arc::new(|_, _| {}),
        );
        manager.start().expect("start manager");
        Fixture {
            _root: root,
            store,
            manager,
            controller,
            executor,
            messages,
        }
    }

    async fn session_fixture(workspace: &Path) -> SessionFixture {
        let root = tempfile::tempdir().expect("tempdir");
        let data = root.path().join("data");
        std::fs::create_dir_all(&data).expect("data");
        let runtime = Arc::new(AiSessionRuntime::new(
            "instance",
            Some(data.join("ai-sessions")),
        ));
        runtime
            .save(named_session("ses_target", "idle", "unknown"))
            .expect("target session");
        runtime
            .save(named_session("ses_source", "idle", "unknown"))
            .expect("source session");
        let attachments = Arc::new(AiSessionConversationAttachmentStore::new(&data));
        let streams = Arc::new(attachments.draft_streams());
        let controller = AiSessionController::new(runtime, attachments, streams, None);
        let messages = Arc::new(StdMutex::new(Vec::new()));
        controller.register_provider(Arc::new(RecordingProvider {
            messages: messages.clone(),
            supports_steering: false,
        }));
        let store = Arc::new(TriggerStore::new(data.join("triggers"), "instance"));
        let session_store = Arc::new(SessionTriggerStore::new(
            data.join("triggers"),
            "instance",
            super::super::session_store::SessionTriggerStoreOptions {
                runtime_store: store.clone(),
                workspace_root: Some(workspace.to_path_buf()),
            },
        ));
        session_store.ensure_initialized().expect("session store");
        let executor = Arc::new(
            TriggerExecutor::new(store.clone(), controller.clone())
                .with_workspace(workspace.to_path_buf())
                .with_session_store(session_store.clone()),
        );
        let manager = TriggerManager::new(
            store.clone(),
            executor.clone(),
            workspace,
            Arc::new(|_, _| {}),
        );
        manager.attach_session_store(session_store.clone());
        manager.start().expect("start manager");
        SessionFixture {
            _root: root,
            session_store,
            manager,
            executor,
            controller,
            messages,
        }
    }

    async fn wait_for_runs(store: &TriggerStore, count: usize) {
        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                if store.load().expect("store").recent_runs.len() >= count {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("trigger run timeout");
    }

    async fn wait_for_session_runs(store: &SessionTriggerStore, count: usize) {
        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                let completed = store
                    .load()
                    .expect("store")
                    .runs
                    .iter()
                    .filter(|run| run.status == SessionTriggerRunStatus::Completed)
                    .count();
                if completed >= count {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("session trigger run timeout");
    }

    fn script_source_for_test(path: &str, timeout_ms: Option<u64>) -> TriggerSourceV2 {
        TriggerSourceV2::Script(ScriptTriggerSource {
            run_with_instance: None,
            source_type: ScriptTriggerSourceType::Script,
            path: path.to_string(),
            args: Vec::new(),
            timeout_ms,
            max_output_bytes: None,
        })
    }

    #[cfg(unix)]
    fn write_test_script(workspace: &Path, body: &str) {
        use std::os::unix::fs::PermissionsExt;
        let path = workspace.join("run.sh");
        std::fs::write(&path, body).expect("write script");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))
            .expect("chmod script");
    }

    async fn wait_for_session_run_status(
        store: &SessionTriggerStore,
        status: SessionTriggerRunStatus,
    ) {
        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                if store
                    .load()
                    .expect("store")
                    .runs
                    .iter()
                    .any(|run| run.status == status)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("session trigger run status timeout");
    }

    #[tokio::test]
    async fn file_watcher_uses_workspace_paths_globs_default_ignores_and_debounce() {
        let workspace = tempfile::tempdir().expect("workspace");
        std::fs::create_dir_all(workspace.path().join("src")).expect("src");
        let fixture = fixture(workspace.path()).await;
        fixture
            .store
            .create(create_input(
                TriggerSource::FileChange {
                    roots: vec![workspace.path().display().to_string()],
                    globs: vec!["**/*.rs".to_string()],
                    ignore: None,
                    debounce_ms: 100,
                },
                "ses_0000000000001",
                "Changed: {{event.summary}}",
            ))
            .expect("create trigger");
        fixture.manager.restart().expect("restart");
        std::fs::write(workspace.path().join("src/main.rs"), "fn main() {}\n").expect("write");
        wait_for_runs(&fixture.store, 1).await;
        let run = fixture.store.load().expect("store").recent_runs.remove(0);
        assert_eq!(run.event_type, TriggerEventType::FileChange);
        assert_eq!(run.status, TriggerRunStatus::Completed);
        assert_eq!(
            run.event_summary.as_deref(),
            Some("Changed files:\nsrc/main.rs")
        );
        assert!(fixture
            .messages
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())[0]
            .contains("src/main.rs"));
        fixture.manager.stop();
    }

    #[tokio::test]
    async fn legacy_trigger_execute_attaches_a_sending_time_message_trigger_snapshot() {
        let workspace = tempfile::tempdir().expect("workspace");
        let fixture = fixture(workspace.path()).await;
        let mut input = create_input(
            TriggerSource::Schedule {
                schedule_kind: controlled_instance_protocol::TriggerScheduleKind::Interval,
                interval_ms: Some(60_000),
                time_of_day: None,
                timezone: None,
                weekdays: None,
                at: None,
            },
            "ses_0000000000001",
            "Legacy prompt body",
        );
        input.name = "Legacy watcher".to_string();
        let created = fixture.store.create(input).expect("create trigger");
        let config_hash = created.config.config_hash.clone();
        fixture
            .executor
            .execute(TriggerExecuteInput {
                config: created.config,
                deployment: created.deployment,
                event_type: TriggerEventType::Manual,
                event_summary: Some("Run now".to_string()),
                prompt_override: None,
            })
            .await
            .expect("execute trigger");
        let session = fixture
            .controller
            .runtime()
            .get("ses_0000000000001")
            .expect("target session");
        let message = session
            .turns
            .as_deref()
            .unwrap_or_default()
            .iter()
            .filter_map(|turn| turn.get("userMessages").and_then(Value::as_array))
            .flatten()
            .last()
            .expect("triggered user message");
        assert_eq!(
            message["trigger"],
            serde_json::json!({
                "name": "Legacy watcher",
                "triggerId": config_hash.clone(),
                "sourceType": "manual",
                "eventSummary": "Run now"
            })
        );
        assert_eq!(message["text"], "Legacy prompt body");
        assert_eq!(
            fixture.messages.lock().unwrap().as_slice(),
            [expected_provider_trigger_message(
                "Legacy watcher",
                &config_hash,
                "manual",
                Some("Run now"),
                "Legacy prompt body",
            )]
        );
        fixture.manager.stop();
    }

    #[tokio::test]
    async fn session_file_watcher_delivers_repeated_changes_from_the_workspace_root() {
        let workspace = tempfile::tempdir().expect("workspace");
        std::fs::create_dir(workspace.path().join("watched")).expect("watch directory");
        let fixture = session_fixture(workspace.path()).await;
        fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    TriggerSourceV2::Trigger(TriggerSource::FileChange {
                        roots: vec!["watched".to_string()],
                        globs: vec!["watched/result.txt".to_string()],
                        ignore: None,
                        debounce_ms: 100,
                    }),
                    "ses_target",
                    None,
                    "{{event.summary}}",
                ),
                None,
                None,
                false,
            )
            .expect("create trigger");
        fixture.manager.restart().expect("restart manager");

        let file = workspace.path().join("watched/result.txt");
        std::fs::write(&file, "created").expect("create file");
        wait_for_session_runs(&fixture.session_store, 1).await;
        std::fs::write(&file, "changed file").expect("change file");
        wait_for_session_runs(&fixture.session_store, 2).await;
        std::fs::remove_file(&file).expect("remove file");
        wait_for_session_runs(&fixture.session_store, 3).await;
        let index = fixture.session_store.load().expect("trigger index");
        assert_eq!(index.runs.len(), 3);
        assert!(index.runs.iter().all(|run| {
            run.event_type == SessionTriggerEventType::FileChange
                && run.event_summary.as_deref() == Some("Changed files:\nwatched/result.txt")
        }));
        fixture.manager.stop();
    }

    #[tokio::test]
    async fn ai_session_filters_require_an_observed_status_or_phase_transition() {
        let workspace = tempfile::tempdir().expect("workspace");
        let fixture = fixture(workspace.path()).await;
        fixture
            .store
            .create(create_input(
                TriggerSource::AiSession {
                    agent: Some("codex".to_string()),
                    statuses: Some(vec![
                        controlled_instance_protocol::TriggerAiSessionStatus::Running,
                    ]),
                    phases: None,
                    events: None,
                },
                "ses_0000000000001",
                "AI {{event.summary}}",
            ))
            .expect("create trigger");
        let idle = session("ses_0000000000001");
        let mut running = idle.clone();
        running.status = "running".to_string();
        running.phase = "thinking".to_string();
        fixture.manager.handle_ai_sessions(&snapshot(&idle));
        fixture.manager.handle_ai_sessions(&snapshot(&running));
        wait_for_runs(&fixture.store, 1).await;
        let run = fixture.store.load().expect("store").recent_runs.remove(0);
        assert_eq!(run.event_type, TriggerEventType::AiSession);
        assert!(run
            .event_summary
            .as_deref()
            .is_some_and(|value| value.contains("idle/unknown -> running/thinking")));
        fixture.manager.stop();
    }

    #[tokio::test]
    async fn session_schedule_uses_the_anchor_and_replays_a_due_occurrence_after_restart() {
        let workspace = tempfile::tempdir().expect("workspace");
        let fixture = session_fixture(workspace.path()).await;
        let created = fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    TriggerSourceV2::Trigger(TriggerSource::Schedule {
                        schedule_kind: controlled_instance_protocol::TriggerScheduleKind::Interval,
                        interval_ms: Some(5_000),
                        time_of_day: None,
                        timezone: None,
                        weekdays: None,
                        at: None,
                    }),
                    "ses_target",
                    None,
                    "Scheduled {{event.type}}",
                ),
                None,
                None,
                false,
            )
            .expect("create session trigger");
        let anchor = parse_datetime(
            &(chrono::Utc::now() - chrono::Duration::milliseconds(6_000))
                .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        )
        .expect("anchor");
        let due = chrono::Utc::now() - chrono::Duration::milliseconds(500);
        fixture
            .session_store
            .update_session_trigger(
                &created.trigger.session_trigger_id,
                SessionTriggerUpdateInput {
                    schedule_anchor_at: Some(
                        anchor.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
                    ),
                    next_run_at: Some(due.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)),
                    ..SessionTriggerUpdateInput::default()
                },
            )
            .expect("set anchor");

        fixture.manager.restart().expect("restart manager");
        wait_for_session_runs(&fixture.session_store, 1).await;
        let index = fixture.session_store.load().expect("store");
        let run = index
            .runs
            .iter()
            .find(|run| run.session_trigger_id == created.trigger.session_trigger_id)
            .expect("run");
        assert_eq!(run.event_type, SessionTriggerEventType::Schedule);
        assert_eq!(run.status, SessionTriggerRunStatus::Completed);
        let trigger = fixture
            .session_store
            .get_session_trigger(&created.trigger.session_trigger_id)
            .expect("store")
            .expect("trigger");
        let next = parse_datetime(trigger.next_run_at.as_deref().expect("next run"))
            .expect("next run timestamp");
        assert!(next > chrono::Utc::now());
        assert_eq!(
            (next - anchor).num_milliseconds() % 5_000,
            0,
            "the next occurrence must stay aligned with the schedule anchor"
        );
        assert!((next - anchor).num_milliseconds() >= 10_000);
        let expected_message = expected_provider_trigger_message(
            "Session trigger",
            &created.trigger.session_trigger_id,
            "schedule",
            Some("Interval 5000ms"),
            "Scheduled schedule",
        );
        assert_eq!(
            fixture.messages.lock().unwrap().as_slice(),
            [expected_message]
        );
        fixture.manager.stop();
    }

    #[tokio::test]
    async fn one_shot_session_schedule_replays_after_restart_and_never_runs_again() {
        let workspace = tempfile::tempdir().expect("workspace");
        let fixture = session_fixture(workspace.path()).await;
        let at = (chrono::Utc::now() - chrono::Duration::milliseconds(500))
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let mut input = session_trigger_input(
            TriggerSourceV2::Trigger(TriggerSource::Schedule {
                schedule_kind: controlled_instance_protocol::TriggerScheduleKind::Once,
                interval_ms: None,
                time_of_day: None,
                timezone: None,
                weekdays: None,
                at: Some(at.clone()),
            }),
            "ses_target",
            None,
            "One-shot {{event.type}}",
        );
        input.max_runs = Some(1);
        let created = fixture
            .session_store
            .create_session_trigger(input, None, None, false)
            .expect("create one-shot trigger");
        assert_eq!(created.trigger.next_run_at.as_deref(), Some(at.as_str()));

        fixture.manager.restart().expect("restart manager");
        wait_for_message_count(&fixture.messages, 1).await;
        assert!(fixture
            .session_store
            .get_session_trigger(&created.trigger.session_trigger_id)
            .expect("store")
            .is_none());

        fixture.manager.stop();
        fixture.manager.start().expect("restart completed manager");
        tokio::time::sleep(Duration::from_millis(200)).await;
        let event_summary = format!("Once at {at}");
        let expected_message = expected_provider_trigger_message(
            "Session trigger",
            &created.trigger.session_trigger_id,
            "schedule",
            Some(&event_summary),
            "One-shot schedule",
        );
        assert_eq!(
            fixture.messages.lock().unwrap().as_slice(),
            [expected_message]
        );
        fixture.manager.stop();
    }

    #[tokio::test]
    async fn restarted_session_trigger_correlates_unknown_deliveries_without_resending() {
        let workspace = tempfile::tempdir().expect("workspace");
        let fixture = session_fixture(workspace.path()).await;
        let written = fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    TriggerSourceV2::Trigger(TriggerSource::Schedule {
                        schedule_kind: controlled_instance_protocol::TriggerScheduleKind::Interval,
                        interval_ms: Some(60_000),
                        time_of_day: None,
                        timezone: None,
                        weekdays: None,
                        at: None,
                    }),
                    "ses_target",
                    None,
                    "Written before restart",
                ),
                None,
                None,
                false,
            )
            .expect("create written trigger");
        let unknown = fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    TriggerSourceV2::Trigger(TriggerSource::Schedule {
                        schedule_kind: controlled_instance_protocol::TriggerScheduleKind::Interval,
                        interval_ms: Some(60_000),
                        time_of_day: None,
                        timezone: None,
                        weekdays: None,
                        at: None,
                    }),
                    "ses_source",
                    None,
                    "Still unknown",
                ),
                None,
                None,
                false,
            )
            .expect("create unknown trigger");
        let (_, written_run) = fixture
            .session_store
            .reserve_run(
                &written.trigger.session_trigger_id,
                SessionTriggerEventType::Schedule,
                None,
                None,
                None,
            )
            .expect("reserve written run");
        fixture
            .session_store
            .start_run(&written_run.run_id)
            .expect("start written run");
        let (_, unknown_run) = fixture
            .session_store
            .reserve_run(
                &unknown.trigger.session_trigger_id,
                SessionTriggerEventType::Schedule,
                None,
                None,
                None,
            )
            .expect("reserve unknown run");
        fixture
            .session_store
            .start_run(&unknown_run.run_id)
            .expect("start unknown run");
        let written_message_id = written_run
            .delivery
            .as_ref()
            .and_then(|delivery| delivery.message_id.clone())
            .expect("written message id");
        fixture
            .controller
            .runtime()
            .update("ses_target", |session| {
                session.turns = Some(vec![serde_json::json!({
                    "id": "turn-written",
                    "userMessages": [{
                        "id": written_message_id,
                        "text": "Written before restart",
                        "attachments": []
                    }]
                })]);
                Ok(true)
            })
            .expect("record authoritative user message");

        fixture
            .session_store
            .recover_interrupted_runs()
            .expect("recover interrupted runs");
        let recovered = fixture
            .session_store
            .load()
            .expect("store")
            .runs
            .into_iter()
            .find(|run| run.run_id == written_run.run_id)
            .expect("recovered run");
        assert_eq!(recovered.status, SessionTriggerRunStatus::Unknown);
        assert_eq!(
            recovered.delivery.as_ref().map(|delivery| delivery.state),
            Some(TriggerDeliveryState::Unknown)
        );

        let reconciled = fixture
            .manager
            .reconcile_unknown_deliveries()
            .await
            .expect("reconcile deliveries");
        assert_eq!(reconciled.len(), 1);
        assert_eq!(reconciled[0].1.run_id, written_run.run_id);
        let runs = fixture.session_store.load().expect("store").runs;
        assert_eq!(
            runs.iter()
                .find(|run| run.run_id == written_run.run_id)
                .and_then(|run| run.delivery.as_ref())
                .map(|delivery| delivery.state),
            Some(TriggerDeliveryState::Written)
        );
        assert_eq!(
            runs.iter()
                .find(|run| run.run_id == unknown_run.run_id)
                .and_then(|run| run.delivery.as_ref())
                .map(|delivery| delivery.state),
            Some(TriggerDeliveryState::Unknown)
        );
        assert!(fixture.messages.lock().unwrap().is_empty());
        fixture.manager.stop();
    }

    #[tokio::test]
    async fn session_trigger_execution_preassigns_the_durable_message_identity() {
        let workspace = tempfile::tempdir().expect("workspace");
        let fixture = session_fixture(workspace.path()).await;
        let created = fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    TriggerSourceV2::Trigger(TriggerSource::Schedule {
                        schedule_kind: controlled_instance_protocol::TriggerScheduleKind::Interval,
                        interval_ms: Some(60_000),
                        time_of_day: None,
                        timezone: None,
                        weekdays: None,
                        at: None,
                    }),
                    "ses_target",
                    None,
                    "Stable identity",
                ),
                None,
                None,
                false,
            )
            .expect("create trigger");
        let executed = fixture
            .executor
            .execute_session_trigger(
                &created.trigger.session_trigger_id,
                SessionTriggerEventType::Schedule,
                None,
                None,
                None,
                None,
            )
            .await
            .expect("execute trigger");
        let message_id = executed
            .run
            .delivery
            .as_ref()
            .and_then(|delivery| delivery.message_id.clone())
            .expect("delivery message id");
        assert!(message_id.starts_with("msg_"));
        assert_eq!(
            executed
                .run
                .delivery
                .as_ref()
                .map(|delivery| delivery.state),
            Some(TriggerDeliveryState::Written)
        );
        let session = fixture
            .controller
            .runtime()
            .get("ses_target")
            .expect("target session");
        let written_message = session
            .turns
            .as_deref()
            .unwrap_or_default()
            .iter()
            .filter_map(|turn| turn.get("userMessages").and_then(Value::as_array))
            .flatten()
            .last()
            .expect("written user message");
        assert_eq!(written_message["id"], message_id.as_str());
        assert_eq!(written_message["text"], "Stable identity");
        let expected_message = expected_provider_trigger_message(
            "Session trigger",
            &created.trigger.session_trigger_id,
            "schedule",
            None,
            "Stable identity",
        );
        assert_eq!(
            fixture.messages.lock().unwrap().as_slice(),
            [expected_message]
        );
        fixture.manager.stop();
    }

    #[tokio::test]
    async fn session_trigger_attaches_a_sending_time_message_trigger_snapshot() {
        let workspace = tempfile::tempdir().expect("workspace");
        let fixture = session_fixture(workspace.path()).await;
        let mut input = session_trigger_input(
            TriggerSourceV2::Trigger(TriggerSource::Schedule {
                schedule_kind: controlled_instance_protocol::TriggerScheduleKind::Interval,
                interval_ms: Some(60_000),
                time_of_day: None,
                timezone: None,
                weekdays: None,
                at: None,
            }),
            "ses_target",
            None,
            "Prompt body without marker",
        );
        input.name = "Nightly review".to_string();
        let created = fixture
            .session_store
            .create_session_trigger(input, None, None, false)
            .expect("create trigger");
        fixture
            .executor
            .execute_session_trigger(
                &created.trigger.session_trigger_id,
                SessionTriggerEventType::Schedule,
                Some("Interval 60000ms".to_string()),
                None,
                None,
                None,
            )
            .await
            .expect("execute trigger");
        let session = fixture
            .controller
            .runtime()
            .get("ses_target")
            .expect("target session");
        let message = session
            .turns
            .as_deref()
            .unwrap_or_default()
            .iter()
            .filter_map(|turn| turn.get("userMessages").and_then(Value::as_array))
            .flatten()
            .last()
            .expect("triggered user message");
        assert_eq!(
            message["trigger"],
            serde_json::json!({
                "name": "Nightly review",
                "triggerId": created.trigger.session_trigger_id.clone(),
                "sourceType": "schedule",
                "eventSummary": "Interval 60000ms"
            })
        );
        assert_eq!(message["text"], "Prompt body without marker");
        let expected_message = expected_provider_trigger_message(
            "Nightly review",
            &created.trigger.session_trigger_id,
            "schedule",
            Some("Interval 60000ms"),
            "Prompt body without marker",
        );
        assert_eq!(
            fixture.messages.lock().unwrap().as_slice(),
            [expected_message]
        );
        fixture.manager.stop();
    }

    #[tokio::test]
    async fn session_trigger_adjust_uses_steer_only_when_busy() {
        let workspace = tempfile::tempdir().expect("workspace");
        let fixture = session_fixture(workspace.path()).await;
        let mut input = session_trigger_input(
            TriggerSourceV2::Trigger(TriggerSource::Schedule {
                schedule_kind: controlled_instance_protocol::TriggerScheduleKind::Interval,
                interval_ms: Some(60_000),
                time_of_day: None,
                timezone: None,
                weekdays: None,
                at: None,
            }),
            "ses_target",
            None,
            "Adjust the turn",
        );
        input.policy = Some(TriggerPolicyInput {
            when_busy: Some(controlled_instance_protocol::TriggerWhenBusy::Steer),
            ..TriggerPolicyInput::default()
        });
        let trigger = fixture
            .session_store
            .create_session_trigger(input, None, None, false)
            .unwrap()
            .trigger;
        for (status, supports_steering, expected) in [
            ("idle", true, "send"),
            ("running", true, "steer"),
            ("running", false, "failed"),
        ] {
            fixture
                .controller
                .register_provider(Arc::new(RecordingProvider {
                    messages: fixture.messages.clone(),
                    supports_steering,
                }));
            let mut session = named_session("ses_target", status, "unknown");
            session.active_turn_id = (status == "running").then(|| "active-turn".to_string());
            fixture.controller.runtime().save(session).unwrap();
            let result = fixture
                .executor
                .execute_session_trigger(
                    &trigger.session_trigger_id,
                    SessionTriggerEventType::Manual,
                    None,
                    None,
                    None,
                    None,
                )
                .await;
            if expected == "failed" {
                let error = result.err().expect("unsupported steering must fail");
                assert_eq!(error.code, "AI_SESSION_STEER_UNSUPPORTED");
                assert_eq!(error.run.unwrap().status, SessionTriggerRunStatus::Failed);
            } else {
                let executed = result.unwrap();
                assert_eq!(executed.result["action"], expected);
                assert_eq!(
                    executed.run.delivery.unwrap().state,
                    TriggerDeliveryState::Written
                );
            }
        }
        let expected_message = expected_provider_trigger_message(
            "Session trigger",
            &trigger.session_trigger_id,
            "manual",
            None,
            "Adjust the turn",
        );
        assert_eq!(
            fixture.messages.lock().unwrap().as_slice(),
            [expected_message.clone(), expected_message]
        );
        fixture.manager.stop();
    }

    #[tokio::test]
    async fn session_source_ref_only_observes_the_selected_source_session() {
        let workspace = tempfile::tempdir().expect("workspace");
        let fixture = session_fixture(workspace.path()).await;
        let source = TriggerSourceV2::Trigger(TriggerSource::AiSession {
            agent: Some("codex".to_string()),
            statuses: Some(vec![
                controlled_instance_protocol::TriggerAiSessionStatus::Running,
            ]),
            phases: None,
            events: None,
        });
        let created = fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    source.clone(),
                    "ses_target",
                    Some(TriggerSourceRef {
                        instance_id: "instance".to_string(),
                        session_id: "ses_source".to_string(),
                    }),
                    "Observed {{event.summary}}",
                ),
                None,
                None,
                false,
            )
            .expect("create source-bound trigger");
        fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    source,
                    "ses_target",
                    Some(TriggerSourceRef {
                        instance_id: "another-instance".to_string(),
                        session_id: "ses_source".to_string(),
                    }),
                    "Must not run",
                ),
                None,
                None,
                false,
            )
            .expect("create foreign-bound trigger");

        let idle_target = named_session_in_story("ses_target", "idle", "unknown", Some("story_a"));
        let idle_source = named_session_in_story("ses_source", "idle", "unknown", Some("story_a"));
        let mut running_source = idle_source.clone();
        running_source.status = "running".to_string();
        running_source.phase = "thinking".to_string();
        fixture
            .manager
            .handle_ai_sessions(&snapshot_all(&[idle_target.clone(), idle_source]));
        fixture
            .manager
            .handle_ai_sessions(&snapshot_all(&[idle_target, running_source]));

        wait_for_session_runs(&fixture.session_store, 1).await;
        let index = fixture.session_store.load().expect("store");
        let completed = index
            .runs
            .iter()
            .filter(|run| run.status == SessionTriggerRunStatus::Completed)
            .collect::<Vec<_>>();
        assert_eq!(completed.len(), 1);
        assert_eq!(
            completed[0].source_event_id.as_deref(),
            Some("ses_source:running:thinking:2026-11-02T00:00:00.000Z")
        );
        let event_summary = "AI session ses_source: idle/unknown -> running/thinking";
        let expected_message = expected_provider_trigger_message(
            "Session trigger",
            &created.trigger.session_trigger_id,
            "ai-session",
            Some(event_summary),
            &format!("Observed {event_summary}"),
        );
        assert_eq!(
            fixture.messages.lock().unwrap().as_slice(),
            [expected_message]
        );
        fixture.manager.stop();
    }

    #[tokio::test]
    async fn ai_session_message_source_runs_once_and_ignores_history_and_user_messages() {
        let workspace = tempfile::tempdir().expect("workspace");
        let fixture = session_fixture(workspace.path()).await;
        let target = named_session_in_story("ses_target", "idle", "unknown", Some("story_a"));
        let source = named_session_in_story("ses_source", "idle", "unknown", Some("story_a"));
        fixture
            .manager
            .handle_ai_sessions(&snapshot_all(&[target, source]));
        let trigger = fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    TriggerSourceV2::Trigger(TriggerSource::AiSession {
                        agent: Some("codex".to_string()),
                        statuses: None,
                        phases: None,
                        events: Some(vec![TriggerAiSessionEvent::Message]),
                    }),
                    "ses_target",
                    Some(TriggerSourceRef {
                        instance_id: "instance".to_string(),
                        session_id: "ses_source".to_string(),
                    }),
                    "Observed {{event.summary}}",
                ),
                None,
                None,
                false,
            )
            .expect("create message trigger");
        let future = (chrono::Utc::now() + chrono::Duration::seconds(2))
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);

        let user_message = AiSessionTimelineItem::UserMessage {
            id: "user-1".to_string(),
            turn_id: "turn-1".to_string(),
            text: "user text".to_string(),
            attachments: None,
        };
        fixture
            .manager
            .handle_ai_session_timeline_item("ses_source", &user_message, &future);
        let reply = AiSessionTimelineItem::AiMessage {
            id: "reply-1".to_string(),
            turn_id: "turn-1".to_string(),
            text: "secret reply text".to_string(),
        };
        fixture.manager.handle_ai_session_timeline_item(
            "ses_source",
            &reply,
            "2020-01-01T00:00:00.000Z",
        );
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert!(fixture.session_store.load().expect("store").runs.is_empty());

        fixture
            .manager
            .handle_ai_session_timeline_item("ses_source", &reply, &future);
        wait_for_session_runs(&fixture.session_store, 1).await;
        fixture
            .manager
            .handle_ai_session_timeline_item("ses_source", &reply, &future);
        tokio::time::sleep(Duration::from_millis(300)).await;

        let index = fixture.session_store.load().expect("store");
        let runs = index
            .runs
            .iter()
            .filter(|run| run.session_trigger_id == trigger.trigger.session_trigger_id)
            .collect::<Vec<_>>();
        assert_eq!(runs.len(), 1);
        assert_eq!(
            runs[0].source_event_id.as_deref(),
            Some("ses_source:turn-1:reply-1")
        );
        let summary = runs[0].event_summary.as_deref().unwrap_or_default();
        assert!(summary.contains("completed reply reply-1"));
        assert!(!summary.contains("secret reply text"));
        let messages = fixture.messages.lock().unwrap().clone();
        assert_eq!(messages.len(), 1);
        assert!(!messages[0].contains("secret reply text"));
        fixture.manager.stop();
    }

    #[tokio::test]
    async fn ai_session_message_source_pauses_when_story_authorization_is_revoked() {
        let workspace = tempfile::tempdir().expect("workspace");
        let fixture = session_fixture(workspace.path()).await;
        let shared_target =
            named_session_in_story("ses_target", "idle", "unknown", Some("story_a"));
        let shared_source =
            named_session_in_story("ses_source", "idle", "unknown", Some("story_a"));
        fixture
            .manager
            .handle_ai_sessions(&snapshot_all(&[shared_target, shared_source]));
        let trigger = fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    TriggerSourceV2::Trigger(TriggerSource::AiSession {
                        agent: None,
                        statuses: None,
                        phases: None,
                        events: Some(vec![TriggerAiSessionEvent::Message]),
                    }),
                    "ses_target",
                    Some(TriggerSourceRef {
                        instance_id: "instance".to_string(),
                        session_id: "ses_source".to_string(),
                    }),
                    "Observed {{event.summary}}",
                ),
                None,
                None,
                false,
            )
            .expect("create message trigger");
        fixture.manager.handle_ai_sessions(&snapshot_all(&[
            named_session_in_story("ses_target", "idle", "unknown", Some("story_b")),
            named_session_in_story("ses_source", "idle", "unknown", Some("story_a")),
        ]));
        let paused = fixture
            .session_store
            .get_session_trigger(&trigger.trigger.session_trigger_id)
            .expect("read trigger")
            .expect("trigger");
        assert_eq!(
            paused.state,
            controlled_instance_protocol::SessionTriggerState::Paused
        );

        let future = (chrono::Utc::now() + chrono::Duration::seconds(2))
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        fixture.manager.handle_ai_session_timeline_item(
            "ses_source",
            &AiSessionTimelineItem::AiMessage {
                id: "reply-2".to_string(),
                turn_id: "turn-2".to_string(),
                text: "ignored".to_string(),
            },
            &future,
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(fixture.session_store.load().expect("store").runs.is_empty());
        fixture.manager.stop();
    }

    #[tokio::test]
    async fn session_trigger_message_listener_fixture_matches_shared_node_contract() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../../test/fixtures/session-trigger-message-listeners.json"
        ))
        .expect("session trigger message listener fixture");
        let workspace = tempfile::tempdir().expect("workspace");
        let session_fixture = session_fixture(workspace.path()).await;
        let target_id = fixture["target"]["id"].as_str().expect("target id");
        let target_story = fixture["target"]["storyId"].as_str().expect("target story");
        let source_id = fixture["source"]["id"].as_str().expect("source id");
        let source_story = fixture["source"]["storyId"].as_str().expect("source story");
        let target = named_session_in_story(target_id, "idle", "responding", Some(target_story));
        let source = named_session_in_story(source_id, "running", "responding", Some(source_story));
        session_fixture
            .manager
            .handle_ai_sessions(&snapshot_all(&[target, source]));

        let trigger = session_fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    TriggerSourceV2::Trigger(TriggerSource::AiSession {
                        agent: None,
                        statuses: None,
                        phases: None,
                        events: Some(vec![TriggerAiSessionEvent::Message]),
                    }),
                    target_id,
                    Some(TriggerSourceRef {
                        instance_id: "instance".to_string(),
                        session_id: source_id.to_string(),
                    }),
                    "Observed {{event.summary}}",
                ),
                None,
                None,
                false,
            )
            .expect("create message trigger")
            .trigger;
        let created_at = parse_datetime(&trigger.created_at).expect("created at");
        for entry in fixture["timeline"].as_array().expect("timeline") {
            let item = entry["item"].clone();
            let item_type = item["type"].as_str().unwrap_or_default();
            if item_type != "ai-message" && item_type != "user-message" {
                continue;
            }
            let item: AiSessionTimelineItem = serde_json::from_value(item).expect("timeline item");
            let generated_at = created_at
                + chrono::Duration::milliseconds(
                    entry["offsetMs"].as_i64().expect("timeline offset"),
                );
            session_fixture.manager.handle_ai_session_timeline_item(
                entry["sessionId"].as_str().expect("timeline session"),
                &item,
                &generated_at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            );
        }

        let expected = &fixture["expected"];
        wait_for_session_runs(
            &session_fixture.session_store,
            expected["completedRuns"].as_u64().expect("completed runs") as usize,
        )
        .await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        let index = session_fixture.session_store.load().expect("store");
        let runs = index
            .runs
            .iter()
            .filter(|run| run.session_trigger_id == trigger.session_trigger_id)
            .collect::<Vec<_>>();
        let completed = runs
            .iter()
            .filter(|run| run.status == SessionTriggerRunStatus::Completed)
            .collect::<Vec<_>>();
        assert_eq!(
            completed.len(),
            expected["completedRuns"].as_u64().expect("completed runs") as usize
        );
        let run = completed.first().expect("completed run");
        assert_eq!(
            run.source_event_id.as_deref(),
            expected["sourceEventId"].as_str()
        );
        assert_eq!(
            run.source_cursor.as_deref(),
            expected["sourceCursor"].as_str()
        );
        let summary = run.event_summary.as_deref().unwrap_or_default();
        for text in expected["summaryIncludes"].as_array().expect("includes") {
            assert!(summary.contains(text.as_str().expect("summary include")));
        }
        for text in expected["summaryExcludes"].as_array().expect("excludes") {
            assert!(!summary.contains(text.as_str().expect("summary exclude")));
        }
        for message in session_fixture.messages.lock().unwrap().iter() {
            for text in expected["messagesExclude"]
                .as_array()
                .expect("message excludes")
            {
                assert!(!message.contains(text.as_str().expect("message exclude")));
            }
        }
        let revoked_target = fixture["authorizationRevocation"]["targetStoryId"]
            .as_str()
            .expect("revoked target story");
        let revoked_source = fixture["authorizationRevocation"]["sourceStoryId"]
            .as_str()
            .expect("revoked source story");
        session_fixture.manager.handle_ai_sessions(&snapshot_all(&[
            named_session_in_story(target_id, "idle", "responding", Some(revoked_target)),
            named_session_in_story(source_id, "running", "responding", Some(revoked_source)),
        ]));
        let paused = session_fixture
            .session_store
            .get_session_trigger(&trigger.session_trigger_id)
            .expect("read trigger")
            .expect("trigger");
        assert_eq!(
            paused.state,
            controlled_instance_protocol::SessionTriggerState::Paused
        );

        session_fixture.manager.handle_ai_session_timeline_item(
            source_id,
            &AiSessionTimelineItem::AiMessage {
                id: "msg_after_revoke".to_string(),
                turn_id: "turn_three".to_string(),
                text: "ignored".to_string(),
            },
            &(created_at + chrono::Duration::milliseconds(5_000))
                .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
        let completed_after_revoke = session_fixture
            .session_store
            .load()
            .expect("store")
            .runs
            .iter()
            .filter(|run| run.status == SessionTriggerRunStatus::Completed)
            .count();
        assert_eq!(completed_after_revoke, completed.len());
        session_fixture.manager.stop();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn script_trigger_runs_once_after_creation() {
        let workspace = tempfile::tempdir().expect("workspace");
        write_test_script(
            workspace.path(),
            "#!/bin/sh\nprintf 'hello from script\\n'\n",
        );
        let fixture = session_fixture(workspace.path()).await;
        let trigger = fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    script_source_for_test("run.sh", None),
                    "ses_target",
                    None,
                    "Result: {{event.summary}}",
                ),
                None,
                Some(SessionTriggerLifecycle::Temporary),
                false,
            )
            .expect("create script trigger")
            .trigger;
        assert_eq!(
            trigger.state,
            controlled_instance_protocol::SessionTriggerState::Active
        );
        fixture.manager.restart().expect("restart");
        wait_for_session_runs(&fixture.session_store, 1).await;
        let messages = fixture.messages.lock().unwrap().clone();
        assert_eq!(messages.len(), 1);
        assert!(messages[0].contains("Script exited with code 0"));
        assert!(messages[0].contains("hello from script"));
        let current = fixture
            .session_store
            .get_session_trigger(&trigger.session_trigger_id)
            .expect("read trigger")
            .expect("trigger");
        assert_eq!(current.runs_accepted, 1);
        let edited = fixture
            .session_store
            .update_session_trigger_with_source_ref(
                &current,
                SessionTriggerUpdateInput {
                    name: Some("Edited script trigger".to_string()),
                    source: Some(script_source_for_test("run.sh", Some(60_000))),
                    action: Some(controlled_instance_protocol::TriggerAction {
                        prompt_template: "Edited: {{event.summary}}".to_string(),
                    }),
                    ..SessionTriggerUpdateInput::default()
                },
                None,
            )
            .expect("edit script trigger")
            .expect("script trigger exists");
        assert!(edited.updated);
        fixture.manager.restart().expect("restart after completion");
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(fixture.messages.lock().unwrap().len(), 1);
        fixture.manager.stop();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn script_trigger_uses_the_final_event_summary_in_the_message_trigger_snapshot() {
        let workspace = tempfile::tempdir().expect("workspace");
        write_test_script(
            workspace.path(),
            "#!/bin/sh\nprintf 'hello from script\\n'\n",
        );
        let fixture = session_fixture(workspace.path()).await;
        let mut input = session_trigger_input(
            script_source_for_test("run.sh", None),
            "ses_target",
            None,
            "Script result: {{event.summary}}",
        );
        input.name = "Script watcher".to_string();
        let created = fixture
            .session_store
            .create_session_trigger(input, None, Some(SessionTriggerLifecycle::Temporary), false)
            .expect("create script trigger");
        fixture.manager.restart().expect("start script");
        wait_for_session_runs(&fixture.session_store, 1).await;
        let session = fixture
            .controller
            .runtime()
            .get("ses_target")
            .expect("target session");
        let message = session
            .turns
            .as_deref()
            .unwrap_or_default()
            .iter()
            .filter_map(|turn| turn.get("userMessages").and_then(Value::as_array))
            .flatten()
            .last()
            .expect("script triggered user message");
        assert_eq!(message["trigger"]["name"], "Script watcher");
        assert_eq!(
            message["trigger"]["triggerId"],
            created.trigger.session_trigger_id.as_str()
        );
        assert_eq!(message["trigger"]["sourceType"], "script");
        let summary = message["trigger"]["eventSummary"]
            .as_str()
            .expect("event summary");
        assert!(summary.contains("Script exited with code 0"));
        assert!(summary.contains("hello from script"));
        let prompt = message["text"].as_str().expect("triggered prompt");
        assert!(prompt.starts_with("Script result: Script exited with code 0"));
        assert!(!prompt.contains("[Trigger context"));
        let expected_message = expected_provider_trigger_message(
            "Script watcher",
            &created.trigger.session_trigger_id,
            "script",
            Some(summary),
            prompt,
        );
        let provider_messages = fixture.messages.lock().unwrap().clone();
        assert_eq!(provider_messages.as_slice(), [expected_message]);
        fixture.manager.stop();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn instance_lifetime_script_stops_silently_and_relaunches_on_startup() {
        let workspace = tempfile::tempdir().expect("workspace");
        write_test_script(workspace.path(), "#!/bin/sh\necho $$ >> launches\nwhile [ ! -f finish ]; do sleep 0.05; done\nprintf 'natural exit\\n'\n");
        let marker = workspace.path().join("launches");
        let starts = || {
            std::fs::read_to_string(&marker)
                .unwrap_or_default()
                .lines()
                .filter_map(|line| line.parse::<libc::pid_t>().ok())
                .collect::<Vec<_>>()
        };
        let load_starts = &starts;
        let wait_for_starts = |count| async move {
            tokio::time::timeout(Duration::from_secs(5), async {
                while load_starts().len() < count {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            })
            .await
            .expect("script launch");
        };
        let fixture = session_fixture(workspace.path()).await;
        let TriggerSourceV2::Script(mut source) = script_source_for_test("run.sh", None) else {
            unreachable!()
        };
        source.run_with_instance = Some(true);
        let trigger = fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    TriggerSourceV2::Script(source),
                    "ses_target",
                    None,
                    "Result: {{event.summary}}",
                ),
                None,
                Some(SessionTriggerLifecycle::Temporary),
                false,
            )
            .expect("create script trigger")
            .trigger;
        fixture.manager.restart().expect("start script");
        wait_for_starts(1).await;
        fixture.manager.restart().expect("reload rules");
        fixture.manager.set_draining(true).expect("stop scripts");
        fixture.manager.wait_for_scripts_to_stop().await;
        assert_eq!(starts().len(), 1);
        assert_eq!(unsafe { libc::kill(starts()[0], 0) }, -1);
        assert!(fixture.session_store.load().unwrap().runs.is_empty());
        assert!(fixture.messages.lock().unwrap().is_empty());

        let reopen = || {
            let store = Arc::new(TriggerStore::new(
                fixture._root.path().join("data/triggers"),
                "instance",
            ));
            let reopened = Arc::new(SessionTriggerStore::new(
                fixture._root.path().join("data/triggers"),
                "instance",
                super::super::session_store::SessionTriggerStoreOptions {
                    runtime_store: store.clone(),
                    workspace_root: Some(workspace.path().to_path_buf()),
                },
            ));
            let executor = Arc::new(
                TriggerExecutor::new(store.clone(), fixture.controller.clone())
                    .with_workspace(workspace.path())
                    .with_session_store(reopened.clone()),
            );
            let manager =
                TriggerManager::new(store, executor, workspace.path(), Arc::new(|_, _| {}));
            manager.attach_session_store(reopened.clone());
            manager.start().expect("start reopened runtime");
            (manager, reopened)
        };
        let (second, store) = reopen();
        wait_for_starts(2).await;
        std::fs::write(workspace.path().join("finish"), "").unwrap();
        wait_for_session_runs(&store, 1).await;
        second.restart().expect("reload rules after exit");
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(starts().len(), 2);
        assert_eq!(fixture.messages.lock().unwrap().len(), 1);
        second.set_draining(true).unwrap();
        second.wait_for_scripts_to_stop().await;

        let (third, store) = reopen();
        wait_for_session_runs(&store, 2).await;
        assert_eq!(starts().len(), 3);
        assert_eq!(
            store
                .get_session_trigger(&trigger.session_trigger_id)
                .unwrap()
                .unwrap()
                .runs_accepted,
            2
        );
        third.stop();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn script_trigger_exit_two_is_silent_and_not_rerun() {
        let workspace = tempfile::tempdir().expect("workspace");
        write_test_script(
            workspace.path(),
            "#!/bin/sh\necho silent output >&2\nexit 2\n",
        );
        let fixture = session_fixture(workspace.path()).await;
        let trigger = fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    script_source_for_test("run.sh", None),
                    "ses_target",
                    None,
                    "{{event.summary}}",
                ),
                None,
                Some(SessionTriggerLifecycle::Temporary),
                false,
            )
            .expect("create silent script trigger")
            .trigger;
        fixture.manager.restart().expect("restart");
        wait_for_session_run_status(&fixture.session_store, SessionTriggerRunStatus::Skipped).await;
        assert!(fixture.messages.lock().unwrap().is_empty());
        let current = fixture
            .session_store
            .get_session_trigger(&trigger.session_trigger_id)
            .expect("read trigger")
            .expect("trigger");
        assert_eq!(current.runs_accepted, 1);
        let run = fixture
            .session_store
            .load()
            .expect("store")
            .runs
            .into_iter()
            .find(|run| run.session_trigger_id == trigger.session_trigger_id)
            .expect("silent run");
        assert_eq!(run.status, SessionTriggerRunStatus::Skipped);
        assert!(run.error.unwrap_or_default().contains("code 2"));
        let delivery = run.delivery.expect("delivery");
        assert_eq!(delivery.state, TriggerDeliveryState::None);
        assert!(delivery.message_id.is_none());

        fixture
            .manager
            .restart()
            .expect("restart after silent exit");
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(fixture.messages.lock().unwrap().is_empty());
        assert_eq!(
            fixture
                .session_store
                .load()
                .expect("store")
                .runs
                .into_iter()
                .filter(|run| run.session_trigger_id == trigger.session_trigger_id)
                .count(),
            1
        );
        fixture.manager.stop();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn script_failures_notify_and_settle_as_failed() {
        let workspace = tempfile::tempdir().expect("workspace");
        write_test_script(
            workspace.path(),
            "#!/bin/sh\necho failed output >&2\nexit 7\n",
        );
        let fixture = session_fixture(workspace.path()).await;
        let trigger = fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    script_source_for_test("run.sh", None),
                    "ses_target",
                    None,
                    "{{event.summary}}",
                ),
                None,
                Some(SessionTriggerLifecycle::Temporary),
                false,
            )
            .expect("create script trigger")
            .trigger;
        fixture
            .session_store
            .update_session_trigger(
                &trigger.session_trigger_id,
                SessionTriggerUpdateInput {
                    state: Some(controlled_instance_protocol::SessionTriggerState::Active),
                    ..SessionTriggerUpdateInput::default()
                },
            )
            .expect("activate script trigger");
        fixture.manager.restart().expect("restart");
        wait_for_session_run_status(&fixture.session_store, SessionTriggerRunStatus::Failed).await;
        tokio::time::timeout(Duration::from_secs(2), async {
            while fixture.messages.lock().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .expect("non-zero failure notification");
        let message = fixture.messages.lock().unwrap()[0].clone();
        assert!(message.contains("Script exited with code 7"));
        assert!(message.contains("failed output"));
        let failed = fixture
            .session_store
            .load()
            .expect("store")
            .runs
            .into_iter()
            .find(|run| run.session_trigger_id == trigger.session_trigger_id)
            .expect("failed run");
        assert_eq!(failed.status, SessionTriggerRunStatus::Failed);
        assert!(failed.error.unwrap_or_default().contains("code 7"));
        assert_eq!(
            failed.delivery.expect("delivery").state,
            TriggerDeliveryState::Written
        );

        let timeout_workspace = tempfile::tempdir().expect("timeout workspace");
        write_test_script(timeout_workspace.path(), "#!/bin/sh\nsleep 30\n");
        let timeout_fixture = session_fixture(timeout_workspace.path()).await;
        let timeout_trigger = timeout_fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    script_source_for_test("run.sh", Some(1_000)),
                    "ses_target",
                    None,
                    "{{event.summary}}",
                ),
                None,
                Some(SessionTriggerLifecycle::Temporary),
                false,
            )
            .expect("create timeout trigger")
            .trigger;
        timeout_fixture
            .session_store
            .update_session_trigger(
                &timeout_trigger.session_trigger_id,
                SessionTriggerUpdateInput {
                    state: Some(controlled_instance_protocol::SessionTriggerState::Active),
                    ..SessionTriggerUpdateInput::default()
                },
            )
            .expect("activate timeout trigger");
        timeout_fixture.manager.restart().expect("restart timeout");
        wait_for_session_run_status(
            &timeout_fixture.session_store,
            SessionTriggerRunStatus::Failed,
        )
        .await;
        tokio::time::timeout(Duration::from_secs(2), async {
            while timeout_fixture.messages.lock().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .expect("timeout failure notification");
        let failed = timeout_fixture
            .session_store
            .load()
            .expect("store")
            .runs
            .into_iter()
            .find(|run| run.status == SessionTriggerRunStatus::Failed)
            .expect("failed run");
        assert!(failed.error.unwrap_or_default().contains("timed out"));
        let timeout_message = timeout_fixture.messages.lock().unwrap()[0].clone();
        assert!(timeout_message.contains("Script failed before triggering"));
        assert!(timeout_message.contains("timed out"));

        let start_failure_workspace = tempfile::tempdir().expect("start failure workspace");
        let start_failure_fixture = session_fixture(start_failure_workspace.path()).await;
        write_test_script(start_failure_workspace.path(), "#!/bin/sh\nexit 0\n");
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(
                start_failure_workspace.path().join("run.sh"),
                std::fs::Permissions::from_mode(0o644),
            )
            .expect("chmod start failure script");
        }
        start_failure_fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    script_source_for_test("run.sh", None),
                    "ses_target",
                    None,
                    "{{event.summary}}",
                ),
                None,
                Some(SessionTriggerLifecycle::Temporary),
                false,
            )
            .expect("create start failure trigger");
        start_failure_fixture
            .manager
            .restart()
            .expect("restart start failure");
        wait_for_session_run_status(
            &start_failure_fixture.session_store,
            SessionTriggerRunStatus::Failed,
        )
        .await;
        tokio::time::timeout(Duration::from_secs(2), async {
            while start_failure_fixture.messages.lock().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .expect("start failure notification");
        assert!(start_failure_fixture.messages.lock().unwrap()[0].contains("could not be started"));
        fixture.manager.stop();
        timeout_fixture.manager.stop();
        start_failure_fixture.manager.stop();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cancelling_or_restarting_does_not_rerun_an_active_script() {
        let workspace = tempfile::tempdir().expect("workspace");
        write_test_script(
            workspace.path(),
            "#!/bin/sh\necho rerun >> marker.txt\nsleep 30\n",
        );
        let fixture = session_fixture(workspace.path()).await;
        let trigger = fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    script_source_for_test("run.sh", None),
                    "ses_target",
                    None,
                    "{{event.summary}}",
                ),
                None,
                Some(SessionTriggerLifecycle::Temporary),
                false,
            )
            .expect("create script trigger")
            .trigger;
        fixture
            .session_store
            .update_session_trigger(
                &trigger.session_trigger_id,
                SessionTriggerUpdateInput {
                    state: Some(controlled_instance_protocol::SessionTriggerState::Active),
                    ..SessionTriggerUpdateInput::default()
                },
            )
            .expect("activate script trigger");
        fixture.manager.restart().expect("restart");
        wait_for_session_run_status(&fixture.session_store, SessionTriggerRunStatus::Running).await;
        let started = std::time::Instant::now();
        fixture
            .session_store
            .update_session_trigger(
                &trigger.session_trigger_id,
                SessionTriggerUpdateInput {
                    state: Some(controlled_instance_protocol::SessionTriggerState::Cancelled),
                    ..SessionTriggerUpdateInput::default()
                },
            )
            .expect("cancel script trigger");
        fixture.manager.restart().expect("restart after cancel");
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if fixture
                    .session_store
                    .get_session_trigger(&trigger.session_trigger_id)
                    .expect("read trigger")
                    .is_none()
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("cancelled script cleanup timeout");
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(fixture.messages.lock().unwrap().is_empty());
        fixture.manager.stop();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn recovered_unknown_script_result_is_never_rerun() {
        let workspace = tempfile::tempdir().expect("workspace");
        write_test_script(workspace.path(), "#!/bin/sh\necho rerun >> marker.txt\n");
        let fixture = session_fixture(workspace.path()).await;
        let trigger = fixture
            .session_store
            .create_session_trigger(
                session_trigger_input(
                    script_source_for_test("run.sh", None),
                    "ses_target",
                    None,
                    "{{event.summary}}",
                ),
                None,
                Some(SessionTriggerLifecycle::Temporary),
                false,
            )
            .expect("create script trigger")
            .trigger;
        fixture
            .session_store
            .update_session_trigger(
                &trigger.session_trigger_id,
                SessionTriggerUpdateInput {
                    state: Some(controlled_instance_protocol::SessionTriggerState::Active),
                    ..SessionTriggerUpdateInput::default()
                },
            )
            .expect("activate script trigger");
        let reservation = fixture
            .session_store
            .reserve_run(
                &trigger.session_trigger_id,
                SessionTriggerEventType::Script,
                None,
                None,
                None,
            )
            .expect("reserve previous script run");
        fixture
            .session_store
            .start_run(&reservation.1.run_id)
            .expect("start previous script run");
        fixture
            .session_store
            .recover_interrupted_runs()
            .expect("recover interrupted runs");
        fixture.manager.restart().expect("restart");
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(!workspace.path().join("marker.txt").exists());
        assert!(fixture.messages.lock().unwrap().is_empty());
        let current = fixture
            .session_store
            .get_session_trigger(&trigger.session_trigger_id)
            .expect("read trigger")
            .expect("trigger");
        assert_eq!(current.runs_accepted, 1);
        let run = fixture
            .session_store
            .load()
            .expect("store")
            .runs
            .into_iter()
            .find(|run| run.run_id == reservation.1.run_id)
            .expect("recovered run");
        assert_eq!(run.status, SessionTriggerRunStatus::Unknown);
        fixture.manager.stop();
    }

    #[tokio::test]
    async fn ai_session_snapshot_without_an_authoritative_removal_keeps_trigger_deployments() {
        let workspace = tempfile::tempdir().expect("workspace");
        let fixture = fixture(workspace.path()).await;
        fixture
            .store
            .create(create_input(
                TriggerSource::AiSession {
                    agent: None,
                    statuses: None,
                    phases: None,
                    events: None,
                },
                "ses_0000000000001",
                "Notify {{event.summary}}",
            ))
            .expect("create trigger");

        let populated = snapshot(&session("ses_0000000000001"));
        fixture.manager.handle_ai_sessions(&populated);
        let mut missing = populated.clone();
        missing.sessions.clear();
        fixture.manager.handle_ai_sessions(&missing);
        assert_eq!(fixture.store.load().expect("store").deployments.len(), 1);

        fixture
            .manager
            .handle_ai_sessions_with_removals(&missing, &["ses_0000000000001".to_string()]);
        assert!(fixture.store.load().expect("store").deployments.is_empty());
        fixture.manager.stop();
    }

    #[tokio::test]
    async fn invalid_schedule_timezone_surfaces_an_error_and_does_not_start_a_fallback_timer() {
        let workspace = tempfile::tempdir().expect("workspace");
        let fixture = fixture(workspace.path()).await;
        fixture
            .store
            .create(create_input(
                TriggerSource::Schedule {
                    schedule_kind: controlled_instance_protocol::TriggerScheduleKind::Daily,
                    interval_ms: None,
                    time_of_day: Some("09:00".to_string()),
                    timezone: Some("Not/A_Timezone".to_string()),
                    weekdays: None,
                    at: None,
                },
                "ses_0000000000001",
                "Scheduled run",
            ))
            .expect("create trigger");
        let error = fixture.manager.restart().expect_err("invalid timezone");
        assert!(error.to_string().contains("unknown timezone"));
        assert!(fixture.store.load().expect("store").recent_runs.is_empty());
        fixture.manager.stop();
    }

    fn null_if_absent(value: Option<&Value>) -> Value {
        value.cloned().unwrap_or(Value::Null)
    }

    fn normalized_run_id(run: &Value, ids: &mut BTreeMap<String, String>) -> String {
        let id = run["id"].as_str().expect("run id").to_string();
        let next = ids.len() + 1;
        ids.entry(id)
            .or_insert_with(|| format!("run_{next}"))
            .clone()
    }

    fn normalize_trigger_run(run: &Value, ids: &mut BTreeMap<String, String>) -> Value {
        let started_at = run["startedAt"].as_str().unwrap_or_default();
        let completed_at = run.get("completedAt").and_then(Value::as_str);
        serde_json::json!({
            "id": normalized_run_id(run, ids),
            "configHash": run["configHash"],
            "deploymentId": null_if_absent(run.get("deploymentId")),
            "instanceId": run["instanceId"],
            "eventType": run["eventType"],
            "status": run["status"],
            "target": {
                "type": run["target"]["type"],
                "aiSessionId": run["target"]["aiSessionId"],
            },
            "promptPreview": run["promptPreview"],
            "eventSummary": null_if_absent(run.get("eventSummary")),
            "error": null_if_absent(run.get("error")),
            "hasStartedAt": !started_at.is_empty(),
            "hasCompletedAt": completed_at.is_some(),
            "completedNotBeforeStarted": completed_at.map(|completed| completed >= started_at),
        })
    }

    fn normalize_trigger_runtime(runtime: &Value) -> Value {
        serde_json::json!({
            "configHash": runtime["configHash"],
            "deploymentId": null_if_absent(runtime.get("deploymentId")),
            "instanceId": runtime["instanceId"],
            "status": runtime["status"],
            "runCount": runtime["runCount"],
            "skippedCount": runtime["skippedCount"],
            "hasLastTriggeredAt": runtime.get("lastTriggeredAt").and_then(Value::as_str).is_some(),
            "hasLastCompletedAt": runtime.get("lastCompletedAt").and_then(Value::as_str).is_some(),
            "hasLastSkippedAt": runtime.get("lastSkippedAt").and_then(Value::as_str).is_some(),
            "lastError": null_if_absent(runtime.get("lastError")),
        })
    }

    fn normalize_trigger_index(index: &Value, ids: &mut BTreeMap<String, String>) -> Value {
        let configs = index["configs"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(&[])
            .iter()
            .map(|config| {
                serde_json::json!({
                    "configHash": config["configHash"],
                    "name": config["name"],
                    "description": null_if_absent(config.get("description")),
                    "source": config["source"],
                    "action": config["action"],
                    "policy": {
                        "cooldownMs": null_if_absent(config["policy"].get("cooldownMs")),
                        "maxConcurrentRuns": config["policy"]["maxConcurrentRuns"],
                        "whenBusy": config["policy"]["whenBusy"],
                    },
                })
            })
            .collect::<Vec<_>>();
        let deployments = index["deployments"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(&[])
            .iter()
            .map(|deployment| {
                serde_json::json!({
                    "configHash": deployment["configHash"],
                    "deploymentId": null_if_absent(deployment.get("deploymentId")),
                    "instanceId": deployment["instanceId"],
                    "origin": deployment["origin"],
                    "enabled": deployment["enabled"],
                    "target": {
                        "type": deployment["target"]["type"],
                        "aiSessionId": deployment["target"]["aiSessionId"],
                    },
                    "localName": null_if_absent(deployment.get("localName")),
                })
            })
            .collect::<Vec<_>>();
        let runtime = index["runtime"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(&[])
            .iter()
            .map(normalize_trigger_runtime)
            .collect::<Vec<_>>();
        let recent_runs = index["recentRuns"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(&[])
            .iter()
            .map(|run| normalize_trigger_run(run, ids))
            .collect::<Vec<_>>();
        serde_json::json!({
            "configs": configs,
            "deployments": deployments,
            "runtime": runtime,
            "recentRuns": recent_runs,
        })
    }

    fn normalize_trigger_event(event: &Value, ids: &mut BTreeMap<String, String>) -> Value {
        match event["type"].as_str().unwrap_or_default() {
            "trigger.run.started" => serde_json::json!({
                "type": event["type"],
                "configHash": event["data"]["configHash"],
                "deploymentId": null_if_absent(event["data"].get("deploymentId")),
                "eventType": event["data"]["eventType"],
            }),
            "trigger.run.completed" => serde_json::json!({
                "type": event["type"],
                "run": normalize_trigger_run(&event["data"]["run"], ids),
                "result": {
                    "provider": event["data"]["result"]["provider"],
                    "action": event["data"]["result"]["action"],
                    "sessionId": event["data"]["result"]["session"]["id"],
                    "turnId": null_if_absent(event["data"]["result"].get("turnId")),
                    "providerTurnId": null_if_absent(event["data"]["result"].get("providerTurnId")),
                    "hasQueueId": event["data"]["result"].get("queueId").and_then(Value::as_str).is_some(),
                },
            }),
            "trigger.run.failed" => serde_json::json!({
                "type": event["type"],
                "configHash": event["data"]["configHash"],
                "error": event["data"]["error"],
            }),
            "trigger.updated" => serde_json::json!({
                "type": event["type"],
                "index": normalize_trigger_index(&event["data"], ids),
            }),
            _ => serde_json::json!({
                "type": event["type"],
                "data": event["data"],
            }),
        }
    }

    async fn wait_for_trigger_event(events: &Arc<StdMutex<Vec<Value>>>, event_type: &str) {
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if events
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .iter()
                    .any(|event| event["type"] == event_type)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("trigger event timeout");
    }

    async fn wait_for_message_count(messages: &Arc<StdMutex<Vec<String>>>, count: usize) {
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if messages
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .len()
                    >= count
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("provider message timeout");
    }

    async fn wait_for_completed_count(events: &Arc<StdMutex<Vec<Value>>>, completed_count: usize) {
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if events
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .iter()
                    .filter(|event| event["type"] == "trigger.run.completed")
                    .count()
                    >= completed_count
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("completed trigger run timeout");
    }

    async fn wait_for_skipped_count(events: &Arc<StdMutex<Vec<Value>>>, skipped_count: usize) {
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if events
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .iter()
                    .filter(|event| event["type"] == "trigger.run.skipped")
                    .count()
                    >= skipped_count
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("skipped trigger run timeout");
    }

    fn manager_gated_snapshots(scenario: &Value) -> Vec<Value> {
        let snapshots = scenario["snapshots"].as_array().expect("snapshots").clone();
        let transitions = scenario["busyTransitions"].as_u64().unwrap_or_default() as usize;
        if transitions == 0 {
            return snapshots;
        }
        let initial = snapshots[0].clone();
        let running = snapshots[1].clone();
        let mut expanded = vec![initial, running.clone()];
        for index in 0..transitions {
            let mut snapshot = running.clone();
            let seconds = 2 + index;
            let updated_at = format!("2026-11-20T00:{:02}:{:02}.000Z", seconds / 60, seconds % 60);
            let session = snapshot["sessions"]
                .as_array_mut()
                .and_then(|sessions| sessions.first_mut())
                .expect("snapshot session");
            session["phase"] = Value::String(if index % 2 == 0 {
                "tool".to_string()
            } else {
                "thinking".to_string()
            });
            session["updatedAt"] = Value::String(updated_at.clone());
            snapshot["updatedAt"] = Value::String(updated_at);
            expanded.push(snapshot);
        }
        expanded
    }

    async fn wait_for_file_run(
        store: &TriggerStore,
        events: &Arc<StdMutex<Vec<Value>>>,
        count: usize,
    ) {
        let result = tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                let runs = store
                    .load()
                    .map(|index| index.recent_runs.len())
                    .unwrap_or_default();
                let completed = events
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .iter()
                    .filter(|event| event["type"] == "trigger.run.completed")
                    .count();
                if runs >= count && completed >= count {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
        if result.is_err() {
            let runs = store
                .load()
                .map(|index| index.recent_runs.len())
                .unwrap_or_default();
            let completed = events
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .iter()
                .filter(|event| event["type"] == "trigger.run.completed")
                .count();
            panic!(
                "file trigger run timeout: expected {count}, runs={runs}, completed={completed}"
            );
        }
    }

    async fn execute_file_watcher_steps(
        scenario: &Value,
        store: &TriggerStore,
        events: &Arc<StdMutex<Vec<Value>>>,
        workspace: &Path,
    ) {
        tokio::time::sleep(Duration::from_millis(300)).await;
        for step in scenario["steps"].as_array().expect("steps") {
            let operation = step["operation"].as_str().expect("file operation");
            match operation {
                "write" | "append" | "write-many" => {
                    let single;
                    let writes = if operation == "write-many" {
                        step["writes"].as_array().expect("writes")
                    } else {
                        single = vec![step.clone()];
                        &single
                    };
                    for write in writes {
                        let file = workspace.join(write["path"].as_str().expect("write path"));
                        std::fs::create_dir_all(file.parent().expect("write parent"))
                            .expect("create write parent");
                        let content = write["content"].as_str().unwrap_or_default();
                        let append =
                            operation == "append" || write["append"].as_bool().unwrap_or(false);
                        if append {
                            let mut current = std::fs::read_to_string(&file).unwrap_or_default();
                            current.push_str(content);
                            std::fs::write(&file, current).expect("append file");
                        } else {
                            std::fs::write(&file, content).expect("write file");
                        }
                    }
                }
                "unlink" => {
                    std::fs::remove_file(
                        workspace.join(step["path"].as_str().expect("unlink path")),
                    )
                    .expect("unlink file");
                }
                "rename" => {
                    let from = workspace.join(step["path"].as_str().expect("rename source"));
                    let to = workspace.join(step["to"].as_str().expect("rename destination"));
                    std::fs::create_dir_all(to.parent().expect("rename parent"))
                        .expect("create rename parent");
                    std::fs::rename(from, to).expect("rename file");
                }
                "wait" => {
                    tokio::time::sleep(Duration::from_millis(
                        step["waitMs"].as_u64().expect("waitMs"),
                    ))
                    .await;
                }
                _ => panic!("unknown file watcher operation: {operation}"),
            }
            wait_for_file_run(
                store,
                events,
                step["waitForRuns"].as_u64().expect("waitForRuns") as usize,
            )
            .await;
            tokio::time::sleep(Duration::from_millis(80)).await;
        }
    }

    fn collect_config_hashes(value: &Value, config_hashes: &mut BTreeMap<String, String>) {
        match value {
            Value::Array(values) => {
                for value in values {
                    collect_config_hashes(value, config_hashes);
                }
            }
            Value::Object(values) => {
                for (key, value) in values {
                    if key == "configHash" {
                        if let Some(config_hash) = value.as_str() {
                            if !config_hashes.contains_key(config_hash) {
                                config_hashes.insert(
                                    config_hash.to_string(),
                                    format!("config_{}", config_hashes.len() + 1),
                                );
                            }
                        }
                    }
                    collect_config_hashes(value, config_hashes);
                }
            }
            _ => {}
        }
    }

    fn stabilize_workspace_value(
        value: Value,
        workspace: &str,
        config_hashes: &BTreeMap<String, String>,
    ) -> Value {
        match value {
            Value::String(value) => {
                let mut normalized = value.replace(workspace, "{{workspace}}");
                for (config_hash, alias) in config_hashes {
                    normalized = normalized.replace(config_hash, alias);
                }
                Value::String(normalized)
            }
            Value::Array(values) => Value::Array(
                values
                    .into_iter()
                    .map(|value| stabilize_workspace_value(value, workspace, config_hashes))
                    .collect(),
            ),
            Value::Object(values) => Value::Object(
                values
                    .into_iter()
                    .map(|(key, value)| {
                        (
                            key,
                            stabilize_workspace_value(value, workspace, config_hashes),
                        )
                    })
                    .collect(),
            ),
            value => value,
        }
    }

    fn stabilize_workspace_observation(
        value: Value,
        workspace: &Path,
        config_hashes: &mut BTreeMap<String, String>,
    ) -> Value {
        collect_config_hashes(&value, config_hashes);
        stabilize_workspace_value(value, &workspace.display().to_string(), config_hashes)
    }

    async fn observe_trigger_execution_scenario(scenario: &Value) -> Value {
        let root = tempfile::tempdir().expect("tempdir");
        let data = root.path().join("data");
        let workspace = root.path().join("workspace");
        std::fs::create_dir_all(&data).expect("data");
        std::fs::create_dir_all(&workspace).expect("workspace");
        if let Some(files) = scenario["initialFiles"].as_object() {
            for (relative, content) in files {
                let file = workspace.join(relative);
                std::fs::create_dir_all(file.parent().expect("initial file parent"))
                    .expect("initial file parent");
                std::fs::write(file, content.as_str().unwrap_or_default()).expect("initial file");
            }
        }
        let runtime = Arc::new(AiSessionRuntime::new(
            "instance",
            Some(data.join("ai-sessions")),
        ));
        if scenario["providerSessionExists"].as_bool().unwrap_or(false) {
            for seed in scenario["sessions"].as_array().expect("sessions") {
                let session: AiSession = serde_json::from_value(seed.clone()).expect("session");
                runtime.save(session).expect("save session");
            }
        }
        let attachments = Arc::new(AiSessionConversationAttachmentStore::new(&data));
        let streams = Arc::new(attachments.draft_streams());
        let controller = AiSessionController::new(runtime, attachments, streams, None);
        let messages = Arc::new(StdMutex::new(Vec::new()));
        let gated = scenario["mode"] == "manager-gated";
        let gate = Arc::new(Notify::new());
        let released = Arc::new(AtomicBool::new(false));
        if gated {
            controller.register_provider(Arc::new(GatedRecordingProvider {
                messages: messages.clone(),
                gate: gate.clone(),
                released: released.clone(),
            }));
        } else {
            controller.register_provider(Arc::new(RecordingProvider {
                messages: messages.clone(),
                supports_steering: false,
            }));
        }
        let store = Arc::new(TriggerStore::new(data.join("triggers"), "instance"));
        let mut trigger_value = scenario["trigger"].clone();
        if scenario["mode"] == "file-watcher" {
            if let Some(roots) = trigger_value["source"]["roots"].as_array_mut() {
                for root in roots {
                    if root.as_str() == Some("{{workspace}}") {
                        *root = Value::String(workspace.display().to_string());
                    }
                }
            }
        }
        let create_input: TriggerCreateInput =
            serde_json::from_value(trigger_value).expect("trigger input");
        let created = store.create(create_input).expect("create trigger");
        let executor = Arc::new(TriggerExecutor::new(store.clone(), controller));
        let published = Arc::new(StdMutex::new(Vec::<Value>::new()));
        let mut ids = BTreeMap::new();

        if scenario["mode"] == "executor-drain" {
            executor.begin_drain();
            let error = executor
                .execute(TriggerExecuteInput {
                    config: created.config,
                    deployment: created.deployment,
                    event_type: TriggerEventType::Manual,
                    event_summary: Some("draining".to_string()),
                    prompt_override: Some("blocked".to_string()),
                })
                .await
                .expect_err("draining executor rejected work");
            executor.end_drain();
            return serde_json::json!({
                "id": scenario["id"],
                "errorCode": error.code(),
                "errorMessage": error.to_string(),
                "messages": messages
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .clone(),
                "events": [],
                "index": normalize_trigger_index(
                    &serde_json::to_value(store.load().expect("reopen triggers")).expect("index"),
                    &mut ids,
                ),
            });
        }

        let sink = published.clone();
        let manager = TriggerManager::new(
            store.clone(),
            executor,
            &workspace,
            Arc::new(move |event_type: &str, payload: Value| {
                sink.lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .push(serde_json::json!({ "type": event_type, "data": payload }));
            }),
        );
        manager.start().expect("start manager");
        if scenario["mode"] == "schedule-accelerated" {
            for _ in 0..4 {
                tokio::task::yield_now().await;
            }
            tokio::time::advance(Duration::from_secs(8 * 24 * 60 * 60)).await;
            wait_for_completed_count(&published, 1).await;
            tokio::time::sleep(Duration::from_millis(80)).await;
            manager.stop();
            let events = published
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .iter()
                .map(|event| normalize_trigger_event(event, &mut ids))
                .collect::<Vec<_>>();
            return serde_json::json!({
                "id": scenario["id"],
                "messages": messages
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .clone(),
                "eventSummaries": events
                    .iter()
                    .filter(|event| event["type"] == "trigger.run.completed")
                    .map(|event| event["run"]["eventSummary"].clone())
                    .collect::<Vec<_>>(),
                "events": events,
                "index": normalize_trigger_index(
                    &serde_json::to_value(store.load().expect("reopen triggers")).expect("index"),
                    &mut ids,
                ),
            });
        }
        if scenario["mode"] == "file-watcher" {
            execute_file_watcher_steps(scenario, &store, &published, &workspace).await;
            manager.stop();
            let raw_published = published
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .clone();
            let events = raw_published
                .iter()
                .map(|event| normalize_trigger_event(event, &mut ids))
                .collect::<Vec<_>>();
            let index = normalize_trigger_index(
                &serde_json::to_value(store.load().expect("reopen triggers")).expect("index"),
                &mut ids,
            );
            let observation = serde_json::json!({
                "id": scenario["id"],
                "messages": messages
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .clone(),
                "eventSummaries": events
                    .iter()
                    .filter(|event| event["type"] == "trigger.run.completed")
                    .map(|event| event["run"]["eventSummary"].clone())
                    .collect::<Vec<_>>(),
                "events": events,
                "index": index,
            });
            let mut config_hashes = BTreeMap::new();
            return stabilize_workspace_observation(observation, &workspace, &mut config_hashes);
        }
        if gated {
            let snapshots = manager_gated_snapshots(scenario);
            let first: AiSessionsSnapshot =
                serde_json::from_value(snapshots[0].clone()).expect("initial snapshot");
            let running: AiSessionsSnapshot =
                serde_json::from_value(snapshots[1].clone()).expect("running snapshot");
            manager.handle_ai_sessions(&first);
            manager.handle_ai_sessions(&running);
            wait_for_message_count(&messages, 1).await;
            for snapshot in snapshots.iter().skip(2) {
                let snapshot: AiSessionsSnapshot =
                    serde_json::from_value(snapshot.clone()).expect("busy snapshot");
                manager.handle_ai_sessions(&snapshot);
            }
            tokio::time::sleep(Duration::from_millis(80)).await;
            let runs_while_first_in_flight = store.load().expect("triggers").recent_runs.len();
            let messages_while_first_in_flight = messages
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .len();
            let index_while_first_in_flight = scenario["captureInFlightIndex"]
                .as_bool()
                .unwrap_or(false)
                .then(|| serde_json::to_value(store.load().expect("triggers")).expect("index"));
            let stop_before_release = scenario["stopBeforeRelease"].as_bool().unwrap_or(false);
            if stop_before_release {
                manager.stop();
                wait_for_skipped_count(
                    &published,
                    scenario["busyTransitions"].as_u64().unwrap_or_default() as usize,
                )
                .await;
            }
            gate.notify_one();
            let completed_runs = scenario["completedRuns"].as_u64().unwrap_or_default() as usize;
            wait_for_completed_count(&published, completed_runs).await;
            tokio::time::sleep(Duration::from_millis(80)).await;
            if !stop_before_release {
                manager.stop();
            }
            let raw_published = published
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .clone();
            let index_while_first_in_flight = index_while_first_in_flight
                .as_ref()
                .map(|index| normalize_trigger_index(index, &mut ids));
            let events = raw_published
                .iter()
                .map(|event| normalize_trigger_event(event, &mut ids))
                .collect::<Vec<_>>();
            let index = normalize_trigger_index(
                &serde_json::to_value(store.load().expect("reopen triggers")).expect("index"),
                &mut ids,
            );
            let completed_runs = events
                .iter()
                .filter(|event| event["type"] == "trigger.run.completed")
                .count();
            let skipped_runs = events
                .iter()
                .filter(|event| event["type"] == "trigger.run.skipped")
                .count();
            if scenario["observation"] == "summary" {
                return serde_json::json!({
                    "id": scenario["id"],
                    "messages": messages
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .clone(),
                    "completedRuns": completed_runs,
                    "skippedRuns": skipped_runs,
                    "runsWhileFirstInFlight": runs_while_first_in_flight,
                    "messagesWhileFirstInFlight": messages_while_first_in_flight,
                    "indexWhileFirstInFlight": index_while_first_in_flight.unwrap_or(Value::Null),
                    "eventTypes": events
                        .iter()
                        .map(|event| event["type"].clone())
                        .collect::<Vec<_>>(),
                    "completedEventRunIds": events
                        .iter()
                        .filter(|event| event["type"] == "trigger.run.completed")
                        .map(|event| event["run"]["id"].clone())
                        .collect::<Vec<_>>(),
                    "skippedReasons": raw_published
                        .iter()
                        .filter(|event| event["type"] == "trigger.run.skipped")
                        .map(|event| event["data"]["reason"].clone())
                        .collect::<Vec<_>>(),
                    "updateEventCount": events
                        .iter()
                        .filter(|event| event["type"] == "trigger.updated")
                        .count(),
                    "index": index,
                });
            }
            return serde_json::json!({
                "id": scenario["id"],
                "messages": messages
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .clone(),
                "completedRuns": completed_runs,
                "skippedRuns": skipped_runs,
                "runsWhileFirstInFlight": runs_while_first_in_flight,
                "messagesWhileFirstInFlight": messages_while_first_in_flight,
                "events": events,
                "index": index,
            });
        }
        let snapshots = scenario["snapshots"].as_array().expect("snapshots");
        let mut runs_after_non_final_snapshots = Vec::new();
        for (index, snapshot) in snapshots.iter().enumerate() {
            let snapshot: AiSessionsSnapshot =
                serde_json::from_value(snapshot.clone()).expect("snapshot");
            if scenario["stopBeforeFinalTransition"]
                .as_bool()
                .unwrap_or(false)
                && index == snapshots.len() - 1
            {
                manager.stop();
            }
            manager.handle_ai_sessions(&snapshot);
            if index < snapshots.len() - 1 {
                tokio::time::sleep(Duration::from_millis(80)).await;
                runs_after_non_final_snapshots
                    .push(store.load().expect("triggers").recent_runs.len());
            }
        }
        wait_for_trigger_event(
            &published,
            scenario["waitForEventType"]
                .as_str()
                .unwrap_or("trigger.updated"),
        )
        .await;
        manager.stop();
        let published = published
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        serde_json::json!({
            "id": scenario["id"],
            "messages": messages
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .clone(),
            "runsAfterNonFinalSnapshots": runs_after_non_final_snapshots,
            "events": published
                .iter()
                .map(|event| normalize_trigger_event(event, &mut ids))
                .collect::<Vec<_>>(),
            "index": normalize_trigger_index(
                &serde_json::to_value(store.load().expect("reopen triggers")).expect("index"),
                &mut ids,
            ),
        })
    }

    #[tokio::test]
    async fn trigger_execution_matches_shared_node_fixtures() {
        let fixtures: Value = serde_json::from_str(include_str!(
            "../../../instance/tests/fixtures/trigger-execution-parity.json"
        ))
        .expect("trigger fixtures");
        for scenario in fixtures["scenarios"].as_array().expect("scenarios") {
            if scenario["mode"] == "schedule-accelerated" {
                continue;
            }
            let actual = observe_trigger_execution_scenario(scenario).await;
            assert_eq!(
                actual, scenario["expected"],
                "trigger parity mismatch: {}",
                scenario["id"]
            );
        }
    }

    #[tokio::test(start_paused = true)]
    async fn trigger_schedule_fixtures_advance_real_timers() {
        let fixtures: Value = serde_json::from_str(include_str!(
            "../../../instance/tests/fixtures/trigger-execution-parity.json"
        ))
        .expect("trigger fixtures");
        for scenario in fixtures["scenarios"]
            .as_array()
            .expect("scenarios")
            .iter()
            .filter(|scenario| scenario["mode"] == "schedule-accelerated")
        {
            let actual = observe_trigger_execution_scenario(scenario).await;
            assert_eq!(
                actual, scenario["expected"],
                "trigger schedule mismatch: {}",
                scenario["id"]
            );
        }
    }

    fn snapshot(session: &AiSession) -> AiSessionsSnapshot {
        snapshot_all(std::slice::from_ref(session))
    }

    fn snapshot_all(sessions: &[AiSession]) -> AiSessionsSnapshot {
        AiSessionsSnapshot {
            running_count: sessions
                .iter()
                .filter(|session| session.status == "running")
                .count() as u64,
            waiting_count: sessions
                .iter()
                .filter(|session| session.status == "waiting")
                .count() as u64,
            stale_count: 0,
            sessions: sessions.iter().map(AiSession::summary).collect(),
            updated_at: "2026-11-02T00:00:00.000Z".to_string(),
        }
    }

    #[test]
    fn await_write_finish_waits_for_size_stability_before_debouncing() {
        let now = Instant::now();
        let mut batch = FileChangeBatch::new(1_500);
        assert_eq!(batch.stability_threshold, AWAIT_WRITE_FINISH_MAX_STABILITY);
        batch.observe_write("src/main.rs".to_string(), now);
        assert!(batch.take_due(now + Duration::from_secs(10)).is_none());

        assert!(batch
            .pending_paths_due(now + Duration::from_millis(49))
            .is_empty());
        assert_eq!(
            batch.pending_paths_due(now + Duration::from_millis(50)),
            ["src/main.rs"]
        );
        batch.poll_path("src/main.rs", Some(10), now + Duration::from_millis(50));
        batch.poll_path("src/main.rs", Some(10), now + Duration::from_millis(100));
        batch.poll_path("src/main.rs", Some(20), now + Duration::from_millis(150));
        batch.poll_path("src/main.rs", Some(20), now + Duration::from_millis(600));
        assert!(batch.take_due(now + Duration::from_millis(649)).is_none());

        batch.poll_path("src/main.rs", Some(20), now + Duration::from_millis(650));
        assert!(batch.take_due(now + Duration::from_millis(2_149)).is_none());
        assert_eq!(
            batch.take_due(now + Duration::from_millis(2_150)),
            Some(vec!["src/main.rs".to_string()])
        );
    }

    #[test]
    fn await_write_finish_uses_short_debounce_as_the_stability_threshold() {
        let now = Instant::now();
        let mut batch = FileChangeBatch::new(100);
        assert_eq!(batch.stability_threshold, Duration::from_millis(100));
        batch.observe_write("quick.txt".to_string(), now);
        batch.poll_path("quick.txt", Some(1), now + Duration::from_millis(50));
        batch.poll_path("quick.txt", Some(1), now + Duration::from_millis(100));
        assert_eq!(
            batch.take_due(now + Duration::from_millis(200)),
            Some(vec!["quick.txt".to_string()])
        );
    }

    #[test]
    fn due_paths_follow_javascript_utf16_sort_order() {
        let now = Instant::now();
        let mut batch = FileChangeBatch::new(0);
        for path in ["😀.txt", "\u{e000}.txt", "z.txt", "a.txt"] {
            batch.observe_write(path.to_string(), now);
        }
        for path in ["😀.txt", "\u{e000}.txt", "z.txt", "a.txt"] {
            batch.poll_path(path, Some(1), now);
        }
        assert_eq!(
            batch.take_due(now),
            Some(vec![
                "a.txt".to_string(),
                "z.txt".to_string(),
                "😀.txt".to_string(),
                "\u{e000}.txt".to_string(),
            ])
        );
    }

    #[test]
    fn unlink_emits_only_for_materialized_paths() {
        let now = Instant::now();
        let mut transient = FileChangeBatch::new(100);
        transient.observe_write("new.txt".to_string(), now);
        transient.observe_remove("new.txt".to_string(), now + Duration::from_millis(10));
        assert!(transient.take_due(now + Duration::from_secs(10)).is_none());

        let mut materialized = FileChangeBatch::new(100);
        materialized.observe_write("stable.txt".to_string(), now);
        materialized.poll_path("stable.txt", Some(1), now + Duration::from_millis(110));
        assert_eq!(
            materialized.take_due(now + Duration::from_millis(220)),
            Some(vec!["stable.txt".to_string()])
        );
        materialized.observe_write("stable.txt".to_string(), now + Duration::from_millis(300));
        materialized.observe_remove("stable.txt".to_string(), now + Duration::from_millis(310));
        assert_eq!(
            materialized.take_due(now + Duration::from_millis(420)),
            Some(vec!["stable.txt".to_string()])
        );

        let mut changed = FileChangeBatch::new(100);
        changed.materialized.insert("old.txt".to_string());
        changed.observe_write("old.txt".to_string(), now);
        changed.observe_remove("old.txt".to_string(), now + Duration::from_millis(10));
        assert_eq!(
            changed.take_due(now + Duration::from_millis(110)),
            Some(vec!["old.txt".to_string()])
        );
    }

    #[test]
    fn pending_writes_hold_the_batch_until_the_whole_change_is_stable() {
        let now = Instant::now();
        let mut batch = FileChangeBatch::new(100);
        batch.materialized.insert("old.ts".to_string());
        batch.observe_remove("old.ts".to_string(), now);
        batch.observe_write("new.ts".to_string(), now);
        assert!(batch.take_due(now + Duration::from_millis(100)).is_none());
        batch.poll_path("new.ts", Some(1), now + Duration::from_millis(100));
        assert!(batch.take_due(now + Duration::from_millis(150)).is_none());
        assert_eq!(
            batch.take_due(now + Duration::from_millis(210)),
            Some(vec!["new.ts".to_string(), "old.ts".to_string()])
        );
    }

    #[test]
    fn notify_events_match_chokidar_add_change_unlink_filtering() {
        let path = PathBuf::from("/workspace/src/main.rs");
        let add = Event::new(EventKind::Create(CreateKind::File)).add_path(path.clone());
        assert_eq!(
            observed_file_events(&add),
            [(path.clone(), ObservedFileEvent::Add)]
        );
        let folder = Event::new(EventKind::Create(CreateKind::Folder)).add_path(path.clone());
        assert!(observed_file_events(&folder).is_empty());
        let unlink = Event::new(EventKind::Remove(RemoveKind::File)).add_path(path.clone());
        assert_eq!(
            observed_file_events(&unlink),
            [(path.clone(), ObservedFileEvent::Remove)]
        );
        let access =
            Event::new(EventKind::Access(notify::event::AccessKind::Any)).add_path(path.clone());
        assert!(observed_file_events(&access).is_empty());

        let renamed = Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
            .add_path(path.clone())
            .add_path(PathBuf::from("/workspace/src/renamed.rs"));
        assert_eq!(
            observed_file_events(&renamed),
            [
                (path.clone(), ObservedFileEvent::Remove),
                (
                    PathBuf::from("/workspace/src/renamed.rs"),
                    ObservedFileEvent::Add
                )
            ]
        );
        let renamed_any =
            Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Any))).add_path(path.clone());
        assert_eq!(
            observed_file_events(&renamed_any),
            [(path, ObservedFileEvent::RenameAny)]
        );
    }

    #[test]
    fn canonical_watcher_paths_are_remapped_to_the_longest_lexical_root() {
        let aliases = [
            (
                PathBuf::from("/private/workspace"),
                PathBuf::from("/workspace"),
            ),
            (
                PathBuf::from("/private/workspace/project"),
                PathBuf::from("/workspace/project"),
            ),
        ];
        assert_eq!(
            remap_watched_path(
                &aliases,
                PathBuf::from("/private/workspace/project/src/main.rs")
            ),
            PathBuf::from("/workspace/project/src/main.rs")
        );
        assert_eq!(
            remap_watched_path(&aliases, PathBuf::from("/physical/other/main.rs")),
            PathBuf::from("/physical/other/main.rs")
        );
    }

    #[test]
    fn runtime_status_and_run_filters_use_the_protocol_vocabulary() {
        assert_eq!(TriggerRuntimeStatus::default(), TriggerRuntimeStatus::Idle);
        assert_eq!(TriggerRunStatus::Started as u8, 0);
    }
}

use super::script_runner::ScriptOutputStream;
use controlled_instance_protocol::{
    ScriptTriggerRuntime, ScriptTriggerRuntimeStatus, TriggerScriptRuntimeChangedEvent,
};
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
    time::Duration,
};

const DEFAULT_OUTPUT_PUBLISH_INTERVAL: Duration = Duration::from_millis(200);

pub type ScriptRuntimePublisher = Arc<dyn Fn(TriggerScriptRuntimeChangedEvent) + Send + Sync>;

#[derive(Clone)]
pub struct ScriptRuntimeTracker {
    state: Arc<Mutex<RuntimeState>>,
    publisher: Arc<Mutex<Option<ScriptRuntimePublisher>>>,
    output_publish_interval: Duration,
}

struct RuntimeState {
    instance_id: String,
    entries: HashMap<String, RuntimeEntry>,
    dirty: HashSet<String>,
    flush_scheduled: bool,
}

struct RuntimeEntry {
    session_id: String,
    generation: u64,
    revision: u64,
    status: ScriptTriggerRuntimeStatus,
    last_stdout_line: Option<String>,
    last_stderr_line: Option<String>,
}

impl Default for ScriptRuntimeTracker {
    fn default() -> Self {
        Self::new("")
    }
}

impl ScriptRuntimeTracker {
    pub fn new(instance_id: impl Into<String>) -> Self {
        Self {
            state: Arc::new(Mutex::new(RuntimeState {
                instance_id: instance_id.into(),
                entries: HashMap::new(),
                dirty: HashSet::new(),
                flush_scheduled: false,
            })),
            publisher: Arc::new(Mutex::new(None)),
            output_publish_interval: DEFAULT_OUTPUT_PUBLISH_INTERVAL,
        }
    }

    pub fn with_output_publish_interval(mut self, interval: Duration) -> Self {
        self.output_publish_interval = interval;
        self
    }

    pub fn set_instance_id(&self, instance_id: impl Into<String>) {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .instance_id = instance_id.into();
    }

    pub fn set_publisher(&self, publisher: Option<ScriptRuntimePublisher>) {
        *self
            .publisher
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = publisher;
    }

    pub fn begin(&self, session_trigger_id: &str, session_id: &str) -> u64 {
        let (generation, event) = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let previous = state.entries.get(session_trigger_id);
            let generation = previous.map_or(1, |entry| entry.generation + 1);
            let revision = previous.map_or(0, |entry| entry.revision);
            state.entries.insert(
                session_trigger_id.to_string(),
                RuntimeEntry {
                    session_id: session_id.to_string(),
                    generation,
                    revision,
                    status: ScriptTriggerRuntimeStatus::Starting,
                    last_stdout_line: None,
                    last_stderr_line: None,
                },
            );
            state.dirty.remove(session_trigger_id);
            let event = publish_event(&mut state, session_trigger_id)
                .expect("started script runtime entry must exist");
            (generation, event)
        };
        self.publish(event);
        generation
    }

    pub fn mark_running(&self, session_trigger_id: &str, generation: u64) {
        let event = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let Some(entry) = state.entries.get_mut(session_trigger_id) else {
                return;
            };
            if entry.generation != generation
                || entry.status != ScriptTriggerRuntimeStatus::Starting
            {
                return;
            }
            entry.status = ScriptTriggerRuntimeStatus::Running;
            state.dirty.remove(session_trigger_id);
            publish_event(&mut state, session_trigger_id)
        };
        if let Some(event) = event {
            self.publish(event);
        }
    }

    pub fn record_line(
        &self,
        session_trigger_id: &str,
        generation: u64,
        stream: ScriptOutputStream,
        text: &str,
    ) {
        if text.is_empty() {
            return;
        }
        let scheduled = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let Some(entry) = state.entries.get_mut(session_trigger_id) else {
                return;
            };
            if entry.generation != generation
                || !matches!(
                    entry.status,
                    ScriptTriggerRuntimeStatus::Starting | ScriptTriggerRuntimeStatus::Running
                )
            {
                return;
            }
            match stream {
                ScriptOutputStream::Stdout => {
                    entry.last_stdout_line = Some(text.to_string());
                }
                ScriptOutputStream::Stderr => {
                    entry.last_stderr_line = Some(text.to_string());
                }
            }
            state.dirty.insert(session_trigger_id.to_string());
            if state.flush_scheduled {
                false
            } else {
                state.flush_scheduled = true;
                true
            }
        };
        if scheduled {
            self.schedule_flush();
        }
    }

    pub fn finish(
        &self,
        session_trigger_id: &str,
        generation: u64,
        status: ScriptTriggerRuntimeStatus,
    ) {
        let event = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let Some(entry) = state.entries.get_mut(session_trigger_id) else {
                return;
            };
            if entry.generation != generation {
                return;
            }
            entry.status = status;
            state.dirty.remove(session_trigger_id);
            publish_event(&mut state, session_trigger_id)
        };
        if let Some(event) = event {
            self.publish(event);
        }
    }

    pub fn retain_only(&self, session_trigger_ids: &HashSet<String>) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state
            .entries
            .retain(|session_trigger_id, _| session_trigger_ids.contains(session_trigger_id));
        state
            .dirty
            .retain(|session_trigger_id| session_trigger_ids.contains(session_trigger_id));
    }

    pub fn snapshot(&self, session_trigger_id: &str) -> Option<ScriptTriggerRuntime> {
        let state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.entries.get(session_trigger_id).map(public_runtime)
    }

    fn schedule_flush(&self) {
        let tracker = self.clone();
        let interval = self.output_publish_interval;
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                tokio::time::sleep(interval).await;
                tracker.flush_dirty();
            });
        } else {
            std::thread::spawn(move || {
                std::thread::sleep(interval);
                tracker.flush_dirty();
            });
        }
    }

    fn flush_dirty(&self) {
        let events = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            state.flush_scheduled = false;
            let ids = state.dirty.drain().collect::<Vec<_>>();
            ids.into_iter()
                .filter_map(|session_trigger_id| publish_event(&mut state, &session_trigger_id))
                .collect::<Vec<_>>()
        };
        for event in events {
            self.publish(event);
        }
    }

    fn publish(&self, event: TriggerScriptRuntimeChangedEvent) {
        let publisher = self
            .publisher
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        if let Some(publisher) = publisher {
            publisher(event);
        }
    }
}

fn publish_event(
    state: &mut RuntimeState,
    session_trigger_id: &str,
) -> Option<TriggerScriptRuntimeChangedEvent> {
    let instance_id = state.instance_id.clone();
    let entry = state.entries.get_mut(session_trigger_id)?;
    entry.revision += 1;
    Some(TriggerScriptRuntimeChangedEvent {
        instance_id,
        session_id: entry.session_id.clone(),
        session_trigger_id: session_trigger_id.to_string(),
        script_runtime: public_runtime(entry),
    })
}

fn public_runtime(entry: &RuntimeEntry) -> ScriptTriggerRuntime {
    let last_output_line = if entry.status == ScriptTriggerRuntimeStatus::Error {
        entry
            .last_stderr_line
            .clone()
            .or_else(|| entry.last_stdout_line.clone())
    } else {
        entry
            .last_stdout_line
            .clone()
            .or_else(|| entry.last_stderr_line.clone())
    };
    ScriptTriggerRuntime {
        revision: entry.revision,
        status: entry.status,
        last_output_line,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn publishes_status_transitions_and_coalesces_output_lines() {
        let tracker = ScriptRuntimeTracker::new("inst_1")
            .with_output_publish_interval(Duration::from_millis(10));
        let published = Arc::new(Mutex::new(Vec::new()));
        let events = published.clone();
        tracker.set_publisher(Some(Arc::new(move |event| {
            events
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .push(event);
        })));

        let generation = tracker.begin("stg_1", "ses_1");
        tracker.mark_running("stg_1", generation);
        tracker.record_line("stg_1", generation, ScriptOutputStream::Stdout, "first");
        tracker.record_line("stg_1", generation, ScriptOutputStream::Stdout, "second");
        std::thread::sleep(Duration::from_millis(40));
        tracker.finish("stg_1", generation, ScriptTriggerRuntimeStatus::Error);
        tracker.finish("stg_1", generation + 1, ScriptTriggerRuntimeStatus::Stopped);

        let events = published
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let snapshot = events
            .iter()
            .map(|event| (event.script_runtime.revision, event.script_runtime.status))
            .collect::<Vec<_>>();
        assert_eq!(
            snapshot,
            vec![
                (1, ScriptTriggerRuntimeStatus::Starting),
                (2, ScriptTriggerRuntimeStatus::Running),
                (3, ScriptTriggerRuntimeStatus::Running),
                (4, ScriptTriggerRuntimeStatus::Error),
            ]
        );
        assert_eq!(
            events
                .last()
                .and_then(|event| event.script_runtime.last_output_line.as_deref()),
            Some("second")
        );
    }

    #[test]
    fn prefers_stderr_for_errors_and_retains_only_existing_triggers() {
        let tracker = ScriptRuntimeTracker::new("inst_1");
        let generation = tracker.begin("stg_1", "ses_1");
        tracker.record_line("stg_1", generation, ScriptOutputStream::Stdout, "out");
        tracker.record_line("stg_1", generation, ScriptOutputStream::Stderr, "err");
        tracker.finish("stg_1", generation, ScriptTriggerRuntimeStatus::Error);
        assert_eq!(
            tracker
                .snapshot("stg_1")
                .and_then(|runtime| runtime.last_output_line),
            Some("err".to_string())
        );
        tracker.retain_only(&HashSet::new());
        assert!(tracker.snapshot("stg_1").is_none());
    }
}

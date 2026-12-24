use chrono::{SecondsFormat, Utc};
use controlled_instance_protocol::{
    project_ai_session_delta_for_consumer_with_snapshots, AiSessionConsumerProjection,
    AiSessionSummary, AiSessionsSnapshot, AiSessionsState,
};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use uuid::Uuid;

const EVENT_RETENTION_MS: i64 = 60 * 60 * 1000;

#[derive(Debug, Clone)]
struct RetainedAiSessionEvent {
    event_type: String,
    payload: Value,
    snapshot: AiSessionsSnapshot,
    revision: u64,
    created_at_ms: i64,
}

pub(crate) fn event_trace_id(prefix: &str) -> String {
    let millis = Utc::now().timestamp_millis().max(0) as u64;
    let mut value = millis;
    let mut digits = Vec::new();
    if value == 0 {
        digits.push(b'0');
    }
    while value > 0 {
        let digit = (value % 36) as u8;
        digits.push(if digit < 10 {
            b'0' + digit
        } else {
            b'a' + digit - 10
        });
        value /= 36;
    }
    digits.reverse();
    let timestamp = String::from_utf8(digits).unwrap_or_else(|_| "0".to_string());
    let random = Uuid::new_v4().simple().to_string();
    format!("{prefix}_{timestamp}_{}", &random[..8])
}

pub struct AiSessionAuthority {
    instance_id: String,
    node_id: Option<String>,
    stream_id: String,
    revision: u64,
    started_at: String,
    last_snapshot: Option<AiSessionsSnapshot>,
    history: VecDeque<RetainedAiSessionEvent>,
}

pub struct AiSessionAuthorityEvent {
    pub event_type: String,
    pub payload: Value,
}

impl AiSessionAuthority {
    pub fn new(
        instance_id: impl Into<String>,
        stream_id: impl Into<String>,
        started_at: String,
    ) -> Self {
        Self {
            instance_id: instance_id.into(),
            node_id: None,
            stream_id: stream_id.into(),
            revision: 0,
            started_at,
            last_snapshot: None,
            history: VecDeque::new(),
        }
    }

    pub fn with_node_id(mut self, node_id: Option<String>) -> Self {
        self.node_id = node_id
            .map(|node_id| node_id.trim().to_string())
            .filter(|node_id| !node_id.is_empty());
        self
    }

    pub fn state(&self, snapshot: AiSessionsSnapshot) -> AiSessionsState {
        AiSessionsState {
            stream_id: self.stream_id.clone(),
            revision: self.revision,
            // State reads do not prune. Match the source owner by deriving
            // this observation time from retained history, falling back to
            // process start after delta pruning. Revision orders the stream.
            last_event_at: self
                .history
                .back()
                .and_then(|event| event.payload["meta"]["generatedAt"].as_str())
                .unwrap_or(&self.started_at)
                .to_string(),
            snapshot,
        }
    }

    pub fn stream_id(&self) -> &str {
        &self.stream_id
    }

    pub fn revision(&self) -> u64 {
        self.revision
    }

    pub fn published_snapshot(&self) -> Option<&AiSessionsSnapshot> {
        self.last_snapshot.as_ref()
    }

    pub fn earliest_retained_revision(&self) -> u64 {
        self.history
            .front()
            .map(|event| event.revision)
            .unwrap_or(self.revision.saturating_add(1))
    }

    pub fn retained_event_count(&self) -> usize {
        self.history.len()
    }

    pub fn snapshot_at_revision(&self, revision: u64) -> Option<&AiSessionsSnapshot> {
        self.history
            .iter()
            .rev()
            .find(|event| event.revision == revision)
            .map(|event| &event.snapshot)
    }

    pub fn prepare(
        &mut self,
        snapshot: AiSessionsSnapshot,
        reason: &str,
    ) -> Option<AiSessionAuthorityEvent> {
        self.prepare_with_clocks(snapshot, reason, now_iso, || Utc::now().timestamp_millis())
    }

    fn prepare_with_clocks(
        &mut self,
        snapshot: AiSessionsSnapshot,
        reason: &str,
        generated_at: impl FnOnce() -> String,
        now_ms: impl FnOnce() -> i64,
    ) -> Option<AiSessionAuthorityEvent> {
        let change = project_authority_change(self.last_snapshot.as_ref(), &snapshot)?;
        self.revision = self.revision.saturating_add(1);
        let meta = self.event_meta_at(reason, generated_at());
        let snapshot_for_history = snapshot.clone();
        let (event_type, payload) = match change {
            AuthorityChange::Snapshot => (
                "ai-session.snapshot",
                json!({ "meta": meta, "snapshot": snapshot }),
            ),
            AuthorityChange::Patch { upserted, removed } => (
                "ai-session.patch",
                json!({ "meta": meta, "upserted": upserted, "removed": removed }),
            ),
        };
        self.last_snapshot = Some(snapshot_for_history.clone());
        self.remember(event_type, &payload, snapshot_for_history, now_ms());
        Some(AiSessionAuthorityEvent {
            event_type: event_type.to_string(),
            payload,
        })
    }

    pub fn snapshot_payload(&self, snapshot: AiSessionsSnapshot, reason: &str) -> Value {
        let meta = self.event_meta(reason);
        json!({ "meta": meta, "snapshot": snapshot })
    }

    fn event_meta(&self, reason: &str) -> Value {
        self.event_meta_at(reason, now_iso())
    }

    fn event_meta_at(&self, reason: &str, generated_at: String) -> Value {
        let mut meta = json!({
            "streamId": self.stream_id,
            "instanceId": self.instance_id,
            "revision": self.revision,
            "traceId": event_trace_id("ais_evt"),
            "generatedAt": generated_at,
            "reason": reason,
        });
        if let (Some(object), Some(node_id)) = (meta.as_object_mut(), self.node_id.as_deref()) {
            object.insert("nodeId".to_string(), json!(node_id));
        }
        if self.revision > 0 {
            meta.as_object_mut().expect("meta object").insert(
                "previousRevision".to_string(),
                json!(self.revision.saturating_sub(1)),
            );
        }
        meta
    }

    #[cfg(test)]
    pub fn delta(&mut self, stream_id: &str, since_revision: f64) -> Value {
        self.delta_at(stream_id, since_revision, Utc::now().timestamp_millis())
    }

    pub fn delta_for_consumer(
        &mut self,
        stream_id: &str,
        since_revision: f64,
        consumer: AiSessionConsumerProjection,
    ) -> Value {
        let now = Utc::now().timestamp_millis();
        self.prune_history(now);
        let snapshots_by_revision = self
            .history
            .iter()
            .filter(|event| event.revision as f64 > since_revision)
            .map(|event| (event.revision, event.snapshot.clone()))
            .collect();
        let mut delta = self.delta_at(stream_id, since_revision, now);
        project_ai_session_delta_for_consumer_with_snapshots(
            &mut delta,
            consumer,
            &snapshots_by_revision,
        );
        delta
    }

    fn delta_at(&mut self, stream_id: &str, since_revision: f64, now_ms: i64) -> Value {
        // Retention also expires while the stream is idle. Match the Node
        // delta owner: prune before evaluating continuity or stream identity.
        self.prune_history(now_ms);
        let latest_revision = self.revision;
        let earliest_retained_revision = self
            .history
            .front()
            .map(|event| event.revision)
            .unwrap_or(latest_revision.saturating_add(1));
        if stream_id != self.stream_id || since_revision > latest_revision as f64 {
            return delta_response(
                &self.stream_id,
                &self.instance_id,
                since_revision,
                latest_revision,
                earliest_retained_revision,
                true,
                Vec::new(),
            );
        }
        if since_revision == latest_revision as f64 {
            return delta_response(
                &self.stream_id,
                &self.instance_id,
                since_revision,
                latest_revision,
                earliest_retained_revision,
                false,
                Vec::new(),
            );
        }
        let events = self
            .history
            .iter()
            .filter(|event| event.revision as f64 > since_revision)
            .collect::<Vec<_>>();
        let sync_required = events
            .first()
            .is_none_or(|event| event.revision as f64 != since_revision + 1.0);
        let events = if sync_required {
            Vec::new()
        } else {
            events
                .into_iter()
                .map(|event| json!({ "type": event.event_type, "payload": event.payload }))
                .collect()
        };
        delta_response(
            &self.stream_id,
            &self.instance_id,
            since_revision,
            latest_revision,
            earliest_retained_revision,
            sync_required,
            events,
        )
    }

    fn remember(
        &mut self,
        event_type: &str,
        payload: &Value,
        snapshot: AiSessionsSnapshot,
        now: i64,
    ) {
        self.prune_history(now);
        self.history.push_back(RetainedAiSessionEvent {
            event_type: event_type.to_string(),
            payload: payload.clone(),
            snapshot,
            revision: self.revision,
            created_at_ms: now,
        });
    }

    fn prune_history(&mut self, now: i64) {
        while self
            .history
            .front()
            .is_some_and(|event| event.created_at_ms < now - EVENT_RETENTION_MS)
        {
            self.history.pop_front();
        }
    }
}

enum AuthorityChange {
    Snapshot,
    Patch {
        upserted: Vec<AiSessionSummary>,
        removed: Vec<String>,
    },
}

fn project_authority_change(
    previous: Option<&AiSessionsSnapshot>,
    next: &AiSessionsSnapshot,
) -> Option<AuthorityChange> {
    let Some(previous) = previous else {
        return Some(AuthorityChange::Snapshot);
    };
    let previous_by_id = previous
        .sessions
        .iter()
        .map(|session| (session.id.as_str(), session))
        .collect::<HashMap<_, _>>();
    let next_ids = next
        .sessions
        .iter()
        .map(|session| session.id.as_str())
        .collect::<std::collections::HashSet<_>>();
    let upserted = next
        .sessions
        .iter()
        .filter(|session| {
            previous_by_id
                .get(session.id.as_str())
                .is_none_or(|previous_session| *previous_session != *session)
        })
        .cloned()
        .collect::<Vec<_>>();
    let removed = previous
        .sessions
        .iter()
        .filter(|session| !next_ids.contains(session.id.as_str()))
        .map(|session| session.id.clone())
        .collect::<Vec<_>>();
    if upserted.is_empty() && removed.is_empty() {
        None
    } else {
        Some(AuthorityChange::Patch { upserted, removed })
    }
}

fn delta_response(
    stream_id: &str,
    instance_id: &str,
    since_revision: f64,
    latest_revision: u64,
    earliest_retained_revision: u64,
    sync_required: bool,
    events: Vec<Value>,
) -> Value {
    json!({
        "streamId": stream_id,
        "instanceId": instance_id,
        "sinceRevision": js_number_value(since_revision),
        "latestRevision": latest_revision,
        "earliestRetainedRevision": earliest_retained_revision,
        "syncRequired": sync_required,
        "events": events,
    })
}

fn js_number_value(number: f64) -> Value {
    if number >= 0.0 && number <= u64::MAX as f64 && number.fract() == 0.0 {
        json!(number as u64)
    } else {
        json!(number)
    }
}

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    mod removal_parity {
        use super::*;
        type Authority = AiSessionAuthority;
        type Snapshot = AiSessionsSnapshot;
        const TOPIC: &str = "ai";
        fn publish(authority: &mut Authority, snapshot: Snapshot, revision: u64) -> Option<Value> {
            let offset = (revision as i64 - 1) * 1000;
            authority
                .prepare_with_clocks(
                    snapshot,
                    if revision == 1 {
                        "startup"
                    } else {
                        "control-action"
                    },
                    || at(offset),
                    || START_MS + offset,
                )
                .map(|event| json!({"type":event.event_type,"payload":event.payload}))
        }
        include!("session_removal_parity.rs");
    }
    mod epoch_parity {
        use super::*;
        type Authority = AiSessionAuthority;
        type Snapshot = AiSessionsSnapshot;
        const TOPIC: &str = "ai";
        include!("session_epoch_parity.rs");
    }
    mod clock_parity {
        include!("ai_session_clock_parity.rs");
    }
    use controlled_instance_protocol::AiSessionsSnapshot;

    fn snapshot(updated_at: &str, sessions: Vec<AiSessionSummary>) -> AiSessionsSnapshot {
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
            sessions,
            updated_at: updated_at.to_string(),
        }
    }

    fn summary(id: &str, title: &str) -> AiSessionSummary {
        let value = json!({
            "id": id,
            "agent": "codex",
            "creationSource": "ai-session",
            "title": title,
            "status": "running",
            "phase": "thinking",
            "startedAt": "2026-11-02T00:00:00.000Z",
            "updatedAt": "2026-11-02T00:00:00.000Z"
        });
        serde_json::from_value(value).expect("summary")
    }

    fn summary_with_selection(id: &str, title: &str, selection: Value) -> AiSessionSummary {
        let mut session = summary(id, title);
        session.model_selection = Some(selection);
        session
    }

    fn builtin_consumer() -> AiSessionConsumerProjection {
        AiSessionConsumerProjection {
            subagents: true,
            next_input_suggestion: true,
            resource_mentions: true,
            browser_target_mentions: true,
            instance_mentions: true,
            side_chats: true,
            builtin_providers:
                controlled_instance_protocol::AiSessionBuiltinProviderSet::from_providers([
                    controlled_instance_protocol::AiSessionBuiltinProvider::OpenAi,
                ]),
        }
    }

    #[test]
    fn trace_ids_use_base36_millis_and_a_short_random_suffix() {
        let trace = event_trace_id("ais_evt");
        let parts = trace.split('_').collect::<Vec<_>>();
        assert_eq!(parts.len(), 4);
        assert_eq!(parts[0], "ais");
        assert_eq!(parts[1], "evt");
        assert!(parts[2]
            .chars()
            .all(|value| value.is_ascii_alphanumeric() && !value.is_ascii_uppercase()));
        assert_eq!(parts[3].len(), 8);
        assert!(parts[3].chars().all(|value| value.is_ascii_hexdigit()));
    }

    #[test]
    fn expired_delta_without_another_publish_matches_node_golden() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/ai-session-authority-parity.json"
        ))
        .expect("Node golden");
        let mut authority = AiSessionAuthority::new(
            "inst_authority",
            "<stream>",
            "2026-11-02T00:00:00.000Z".to_string(),
        );
        for (index, story) in [
            None,
            Some("story-one"),
            Some("story-offline"),
            Some("story-after-reconnect"),
        ]
        .into_iter()
        .enumerate()
        {
            let mut session = summary("ses_authority", "Initial title");
            session.status = "idle".to_string();
            session.phase = "unknown".to_string();
            session.provider_session_id = Some("provider-authority".to_string());
            session.story_id = story.map(str::to_string);
            authority
                .prepare(
                    snapshot("2026-11-02T00:00:00.000Z", vec![session]),
                    if index == 0 {
                        "startup"
                    } else {
                        "control-action"
                    },
                )
                .expect("publish");
        }
        // Advance the retention age without sleeping or publishing a new event.
        // This is owner-level time control; transport is covered separately.
        for event in &mut authority.history {
            event.created_at_ms -= EVENT_RETENTION_MS + 1;
        }
        let mut expected = fixture["expected"]["expired"].clone();
        expected["instanceId"] = json!("inst_authority");
        let actual = authority.delta("<stream>", 2.0);
        assert_eq!(
            actual, expected,
            "C05: expired history must require a snapshot"
        );
    }

    #[test]
    fn first_change_is_a_snapshot_and_later_changes_are_ordered_patches() {
        let mut authority =
            AiSessionAuthority::new("ins_1", "ais_1", "2026-11-02T00:00:00.000Z".to_string());
        let first = authority
            .prepare(
                snapshot("2026-11-02T00:00:00.000Z", vec![summary("ses_1", "One")]),
                "startup",
            )
            .expect("snapshot");
        assert_eq!(first.event_type, "ai-session.snapshot");
        assert_eq!(first.payload["meta"]["revision"], 1);
        assert_eq!(first.payload["meta"]["previousRevision"], 0);
        assert!(authority
            .prepare(
                snapshot("2026-11-02T00:00:01.000Z", vec![summary("ses_1", "One")]),
                "control-action"
            )
            .is_none());

        let patch = authority
            .prepare(
                snapshot(
                    "2026-11-02T00:00:02.000Z",
                    vec![summary("ses_1", "Renamed")],
                ),
                "control-action",
            )
            .expect("patch");
        assert_eq!(patch.event_type, "ai-session.patch");
        assert_eq!(patch.payload["meta"]["revision"], 2);
        assert_eq!(patch.payload["meta"]["previousRevision"], 1);
        assert_eq!(patch.payload["upserted"][0]["title"], "Renamed");

        let delta = authority.delta("ais_1", 1.0);
        assert_eq!(delta["syncRequired"], false);
        assert_eq!(delta["events"][0]["type"], "ai-session.patch");
        assert_eq!(authority.delta("other", 1.0)["syncRequired"], true);
    }

    #[test]
    fn retained_snapshots_project_builtin_selections_for_consumer_deltas() {
        let builtin_selection = json!({
            "builtinProvider": "openai",
            "modelName": "shared-model",
            "modelUpstreamName": "shared-upstream"
        });
        let mut authority =
            AiSessionAuthority::new("ins_1", "ais_1", "2026-11-02T00:00:00.000Z".to_string());
        authority
            .prepare(
                snapshot(
                    "2026-11-02T00:00:00.000Z",
                    vec![summary_with_selection(
                        "ses_1",
                        "Version 1",
                        builtin_selection.clone(),
                    )],
                ),
                "startup",
            )
            .expect("snapshot");
        let version_two = summary_with_selection("ses_1", "Version 2", builtin_selection.clone());
        let patch_two = authority
            .prepare(
                snapshot("2026-11-02T00:00:01.000Z", vec![version_two]),
                "control-action",
            )
            .expect("patch two");
        assert_eq!(patch_two.event_type, "ai-session.patch");
        assert_eq!(
            patch_two.payload["upserted"][0]["modelSelection"],
            builtin_selection
        );
        assert_eq!(
            authority
                .snapshot_at_revision(2)
                .expect("snapshot two")
                .sessions[0]
                .model_selection,
            Some(builtin_selection.clone())
        );

        let version_three = summary_with_selection("ses_1", "Version 3", builtin_selection.clone());
        let patch_three = authority
            .prepare(
                snapshot("2026-11-02T00:00:02.000Z", vec![version_three]),
                "control-action",
            )
            .expect("patch three");
        assert_eq!(patch_three.event_type, "ai-session.patch");
        assert_eq!(patch_three.payload["meta"]["revision"], 3);

        let delta = authority.delta_for_consumer("ais_1", 1.0, Default::default());
        assert_eq!(delta["syncRequired"], false);
        let events = delta["events"].as_array().expect("events");
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["type"], "ai-session.snapshot");
        assert_eq!(events[0]["payload"]["meta"]["revision"], 2);
        assert_eq!(
            events[0]["payload"]["snapshot"]["sessions"][0]["title"],
            "Version 2"
        );
        assert!(events[0]["payload"]["snapshot"]["sessions"][0]
            .get("modelSelection")
            .is_none());
        assert_eq!(events[1]["type"], "ai-session.snapshot");
        assert_eq!(events[1]["payload"]["meta"]["revision"], 3);
        assert_eq!(
            events[1]["payload"]["snapshot"]["sessions"][0]["title"],
            "Version 3"
        );
        assert!(events[1]["payload"]["snapshot"]["sessions"][0]
            .get("modelSelection")
            .is_none());

        let opted_in = authority.delta_for_consumer("ais_1", 1.0, builtin_consumer());
        let opted_events = opted_in["events"].as_array().expect("opted events");
        assert_eq!(opted_events[0]["type"], "ai-session.patch");
        assert_eq!(opted_events[0]["payload"]["meta"]["revision"], 2);
        assert_eq!(
            opted_events[0]["payload"]["upserted"][0]["modelSelection"],
            builtin_selection
        );
        assert_eq!(opted_events[1]["type"], "ai-session.patch");
        assert_eq!(opted_events[1]["payload"]["meta"]["revision"], 3);
        assert_eq!(
            opted_events[1]["payload"]["upserted"][0]["modelSelection"],
            builtin_selection
        );
        assert!(authority.snapshot_at_revision(4).is_none());
    }

    #[test]
    fn node_identity_is_explicit_configuration_not_process_environment() {
        let mut without_node =
            AiSessionAuthority::new("ins_1", "ais_1", "2026-11-02T00:00:00.000Z".to_string());
        let event = without_node
            .prepare(
                snapshot("2026-11-02T00:00:00.000Z", vec![summary("ses_1", "One")]),
                "startup",
            )
            .expect("snapshot");
        assert!(event.payload["meta"].get("nodeId").is_none());

        let mut with_node =
            AiSessionAuthority::new("ins_1", "ais_1", "2026-11-02T00:00:00.000Z".to_string())
                .with_node_id(Some(" node_configured ".to_string()));
        let event = with_node
            .prepare(
                snapshot("2026-11-02T00:00:00.000Z", vec![summary("ses_1", "One")]),
                "startup",
            )
            .expect("snapshot");
        assert_eq!(event.payload["meta"]["nodeId"], "node_configured");
    }
}

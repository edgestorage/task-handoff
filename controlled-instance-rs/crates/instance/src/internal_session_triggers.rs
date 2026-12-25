use crate::thctl_instance_connections::ThctlInstanceConnectionService;
use controlled_instance_ai_session::{
    normalize_ai_session_message_trigger, AiSession, AiSessionController, AiSessionMessageInput,
    ProviderError, ProviderMessageInput,
};
use controlled_instance_protocol::AiSessionMessageTriggerSourceType;
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, Weak},
    time::Duration,
};
use tokio::sync::{broadcast, watch};

type Entries = Mutex<HashMap<String, watch::Sender<()>>>;

#[derive(Clone, Default)]
pub(crate) struct InternalSessionTriggers(Arc<Entries>);

pub(crate) struct PendingTurn {
    entries: Weak<Entries>,
    changes: watch::Receiver<()>,
    session_id: String,
    turn_id: String,
    user_message_id: Option<String>,
}

fn user_message_id(turn: &Value) -> Option<&str> {
    turn.get("userMessages")?
        .as_array()?
        .last()?
        .get("id")?
        .as_str()
}

impl InternalSessionTriggers {
    pub fn begin(&self, session: &AiSession) -> Option<PendingTurn> {
        let mut entries = self.0.lock().unwrap();
        entries.remove(&session.id);
        if !matches!(session.status.as_str(), "running" | "waiting") {
            return None;
        }
        let turn = session.turns.as_ref()?.last()?;
        let (sender, changes) = watch::channel(());
        let pending = PendingTurn {
            entries: Arc::downgrade(&self.0),
            changes,
            session_id: session.id.clone(),
            turn_id: turn.get("id")?.as_str()?.to_string(),
            user_message_id: user_message_id(turn).map(str::to_owned),
        };
        entries.insert(session.id.clone(), sender);
        Some(pending)
    }

    pub fn changed(&self) {
        for sender in self.0.lock().unwrap().values() {
            sender.send_replace(());
        }
    }

    pub fn cancel(&self, session_id: &str) {
        self.0.lock().unwrap().remove(session_id);
    }

    pub fn clear(&self) {
        self.0.lock().unwrap().clear();
    }
}

impl PendingTurn {
    fn claim(&self) -> bool {
        let Some(entries) = self.entries.upgrade() else {
            return false;
        };
        let mut entries = entries.lock().unwrap();
        if entries
            .get(&self.session_id)
            .is_some_and(|sender| self.changes.same_channel(&sender.subscribe()))
        {
            entries.remove(&self.session_id);
            return true;
        }
        false
    }

    fn same_turn(&self, session: &AiSession) -> bool {
        let Some(turn) = session.turns.as_ref().and_then(|turns| turns.last()) else {
            return false;
        };
        session.status != "failed"
            && turn["status"] != "failed"
            && turn["id"] == self.turn_id
            && user_message_id(turn) == self.user_message_id.as_deref()
            && session
                .active_turn_id
                .as_ref()
                .is_none_or(|id| id == &self.turn_id || turn["providerTurnId"] == *id)
    }

    fn completed(&self, session: &AiSession) -> bool {
        session.status == "idle"
            && session
                .turns
                .as_ref()
                .and_then(|turns| turns.last())
                .is_some_and(|turn| turn["status"] == "completed")
    }

    pub fn arm_thctl(
        self,
        controller: Arc<AiSessionController>,
        connections: Arc<ThctlInstanceConnectionService>,
        request_ref: String,
    ) -> bool {
        if self.changes.has_changed().is_err()
            || !controller
                .runtime()
                .get(&self.session_id)
                .is_some_and(|session| self.same_turn(&session))
            || !connections
                .continuation_state(&request_ref, &self.session_id)
                .is_some_and(|state| state.remaining_ms > 0)
        {
            return false;
        }
        tokio::spawn(async move {
            let mut pending = self;
            if let Err(error) = pending.run(&controller, &connections, &request_ref).await {
                tracing::warn!(%error, session_id = %pending.session_id, "internal session continuation failed");
            }
        });
        true
    }

    async fn run(
        &mut self,
        controller: &Arc<AiSessionController>,
        connections: &ThctlInstanceConnectionService,
        request_ref: &str,
    ) -> Result<(), ProviderError> {
        let mut changed = connections.subscribe();
        loop {
            let Some(state) = connections.continuation_state(request_ref, &self.session_id) else {
                break;
            };
            let Some(session) = controller.runtime().get(&self.session_id) else {
                break;
            };
            if state.remaining_ms <= 0
                || !self.same_turn(&session)
                || self.changes.has_changed().is_err()
            {
                break;
            }
            if state.ready && self.completed(&session) {
                let pending = &*self;
                let done = controller.with_trigger_dispatch_gate(&self.session_id, |mut gate| async move {
                    let latest = connections.continuation_state(request_ref, &pending.session_id);
                    let Some(latest) = latest else { return Ok::<_, ProviderError>(true) };
                    if latest.remaining_ms <= 0 || !pending.same_turn(gate.session()) {
                        return Ok(true);
                    }
                    if !latest.ready || !pending.completed(gate.session()) || gate.busy() || gate.has_pending_user_queue() || gate.session().queue.paused == Some(true) {
                        return Ok(false);
                    }
                    if pending.claim() {
                        let input = AiSessionMessageInput {
                            message: "The approved thctl connection is ready. Continue the task that was waiting for this authorization. Do not replay completed operations.".to_string(),
                            ..Default::default()
                        };
                        let mut message = ProviderMessageInput::from_wire(&input);
                        message.trigger = normalize_ai_session_message_trigger(
                            "THCTL", AiSessionMessageTriggerSourceType::AiSession, None, None,
                        );
                        gate.start(message).await?;
                    }
                    Ok(true)
                }).await??;
                if done {
                    break;
                }
            }
            tokio::select! {
                result = self.changes.changed() => if result.is_err() { break; },
                result = changed.recv() => if matches!(result, Err(broadcast::error::RecvError::Closed)) { break; },
                _ = tokio::time::sleep(Duration::from_millis(state.remaining_ms as u64)) => break,
            }
        }
        Ok(())
    }
}

impl Drop for PendingTurn {
    fn drop(&mut self) {
        self.claim();
    }
}

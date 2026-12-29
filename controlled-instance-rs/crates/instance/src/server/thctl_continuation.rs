use super::*;
use controlled_instance_protocol::{
    AiSessionAgentToolName, ThctlInstanceConnectionDecision, ThctlInstanceConnectionDecisionKind,
};

async fn fixture() -> (AppState, tempfile::TempDir) {
    let (mut state, root) = test_state();
    attach_tool_catalog(&state).await;
    state
        .ai_session_controller
        .register_provider(Arc::new(TriggerSendProvider));
    state.thctl_instance_agent_tools = Arc::new(crate::ThctlInstanceAgentTools::with_clock(
        state.thctl_instance_connections.clone(),
        Arc::new(|| chrono::Utc::now().timestamp_millis()),
        std::time::Duration::ZERO,
    ));
    (state, root)
}

async fn request(state: &AppState, id: &str) -> String {
    let mut session = trigger_tool_session(id, id, None);
    session.status = "running".into();
    session.active_turn_id = Some("original".into());
    session.turns = Some(vec![json!({"id":"original", "status":"running"})]);
    state.ai_sessions.save(session).unwrap();
    let output = invoke_session_trigger_tool(
        state,
        id,
        AiSessionAgentToolName::ThctlInstanceConnection,
        json!({}),
        None,
    )
    .await
    .unwrap();
    assert_eq!(output["status"], "pending");
    assert!(output["message"]
        .as_str()
        .unwrap()
        .contains("resume automatically"));
    output["requestRef"].as_str().unwrap().to_string()
}

fn finish(state: &AppState, id: &str, turn: &str) {
    let mut session = state.ai_sessions.get(id).unwrap();
    session.status = "idle".into();
    session.active_turn_id = None;
    session.turns = Some(vec![json!({"id":turn, "status":"completed"})]);
    state.ai_sessions.save(session).unwrap();
    state.publish_ai_session_snapshot("provider-event");
}

fn decide(state: &AppState, request_ref: &str, decision: ThctlInstanceConnectionDecisionKind) {
    let service = &state.thctl_instance_connections;
    service
        .decide(
            "cp_a",
            "Alpha",
            request_ref,
            &ThctlInstanceConnectionDecision {
                decision,
                expected_generation: service.generation().to_string(),
                expected_request_revision: 0,
            },
        )
        .unwrap();
}

#[tokio::test]
async fn thctl_instance_continuation_only_starts_idle_original_waiters_once() {
    let (state, _root) = fixture().await;
    let request_ref = request(&state, "first").await;
    for id in ["second", "stopped", "replaced"] {
        assert_eq!(request(&state, id).await, request_ref);
    }
    let listed = invoke_session_trigger_tool(
        &state,
        "first",
        AiSessionAgentToolName::ListSessionTriggers,
        json!({}),
        None,
    )
    .await
    .unwrap();
    assert_eq!(listed["triggers"], json!([]));
    state.internal_triggers.cancel("stopped");
    finish(&state, "stopped", "original");
    finish(&state, "replaced", "new-task");
    finish(&state, "first", "original");
    decide(
        &state,
        &request_ref,
        ThctlInstanceConnectionDecisionKind::Approve,
    );
    tokio::task::yield_now().await;
    assert_eq!(state.ai_sessions.get("first").unwrap().status, "idle");
    let mut changes = state.ai_session_controller.subscribe_changes();
    let (sender, _receiver) = tokio::sync::mpsc::channel(8);
    state
        .thctl_instance_connections
        .attach_channel("cp_a", "Alpha", None, sender)
        .unwrap();
    tokio::task::yield_now().await;
    assert_eq!(state.ai_sessions.get("first").unwrap().status, "running");
    assert!(changes.try_recv().is_ok());
    let first = state.ai_sessions.get("first").unwrap();
    let turns = first.turns.unwrap();
    assert_eq!(
        turns.last().unwrap()["userMessages"][0]["trigger"]["name"],
        "THCTL"
    );
    assert_eq!(
        state
            .ai_sessions
            .get("second")
            .unwrap()
            .active_turn_id
            .as_deref(),
        Some("original")
    );
    finish(&state, "second", "original");
    tokio::task::yield_now().await;
    assert_eq!(state.ai_sessions.get("second").unwrap().status, "running");
    finish(&state, "first", "original");
    let (sender, _receiver) = tokio::sync::mpsc::channel(8);
    state
        .thctl_instance_connections
        .attach_channel("cp_a", "Alpha", None, sender)
        .unwrap();
    tokio::task::yield_now().await;
    for id in ["first", "stopped", "replaced"] {
        assert_eq!(state.ai_sessions.get(id).unwrap().status, "idle");
    }
}

#[tokio::test]
async fn thctl_instance_denied_or_revoked_wait_never_uses_another_grant() {
    let (state, _root) = fixture().await;
    let denied = request(&state, "denied").await;
    decide(&state, &denied, ThctlInstanceConnectionDecisionKind::Deny);
    let revoked = request(&state, "revoked").await;
    decide(
        &state,
        &revoked,
        ThctlInstanceConnectionDecisionKind::Approve,
    );
    let service = &state.thctl_instance_connections;
    service
        .revoke(
            "cp_a",
            &controlled_instance_protocol::ThctlInstanceConnectionRevoke {
                expected_generation: service.generation().to_string(),
                expected_authorization_revision: 1,
            },
        )
        .unwrap();
    let fresh = request(&state, "fresh").await;
    decide(&state, &fresh, ThctlInstanceConnectionDecisionKind::Approve);
    let (sender, _receiver) = tokio::sync::mpsc::channel(8);
    service
        .attach_channel("cp_a", "Alpha", None, sender)
        .unwrap();
    for id in ["denied", "revoked", "fresh"] {
        finish(&state, id, "original");
    }
    tokio::task::yield_now().await;
    assert_eq!(state.ai_sessions.get("denied").unwrap().status, "idle");
    assert_eq!(state.ai_sessions.get("revoked").unwrap().status, "idle");
    assert_eq!(state.ai_sessions.get("fresh").unwrap().status, "running");
}

use super::*;
use controlled_instance_ai_session::{
    AiSessionControlProvider, AiSessionModelSelection, ProviderCreateResult, ProviderError,
    ProviderSideChatForkInput,
};
use std::sync::{
    atomic::{AtomicBool, AtomicUsize, Ordering},
    Mutex,
};

#[derive(Default)]
struct FakeSideChatProvider {
    forks: AtomicUsize,
    fail_fork: AtomicBool,
    fail_delete: AtomicBool,
    deletes: Mutex<Vec<String>>,
    archives: Mutex<Vec<String>>,
}

impl FakeSideChatProvider {
    fn fork_count(&self) -> usize {
        self.forks.load(Ordering::SeqCst)
    }

    fn deleted(&self) -> Vec<String> {
        self.deletes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn archived(&self) -> Vec<String> {
        self.archives
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }
}

#[async_trait::async_trait]
impl AiSessionControlProvider for FakeSideChatProvider {
    fn agent(&self) -> &str {
        "codex"
    }

    fn capability(&self) -> AiSessionProviderCapability {
        AiSessionProviderCapability {
            agent: "codex".to_string(),
            actions: AiSessionProviderActions::default(),
            permission_modes: Vec::new(),
            timeline: AiSessionProviderTimelineCapabilities::default(),
            model_selection: None,
            reasoning_effort: None,
            hierarchy: None,
            mentions: None,
            subscription: None,
        }
    }

    async fn fork_side_chat(
        &self,
        source: &AiSession,
        _input: ProviderSideChatForkInput,
    ) -> Result<ProviderCreateResult, ProviderError> {
        if self.fail_fork.load(Ordering::SeqCst) {
            return Err(ProviderError::new(
                "AI_SESSION_SIDE_CHAT_PROVIDER_UNAVAILABLE",
                "fake provider fork failed",
                503,
            ));
        }
        let index = self.forks.fetch_add(1, Ordering::SeqCst) + 1;
        Ok(ProviderCreateResult {
            provider_session_id: format!("thread-side-{index}"),
            cwd: source
                .cwd
                .as_deref()
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/workspace")),
            model_selection: None::<AiSessionModelSelection>,
            reasoning_effort: Some("medium".to_string()),
        })
    }

    async fn archive_session(&self, provider_session_id: &str) -> Result<(), ProviderError> {
        self.archives
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(provider_session_id.to_string());
        Ok(())
    }

    async fn delete_session(&self, provider_session_id: &str) -> Result<(), ProviderError> {
        if self.fail_delete.load(Ordering::SeqCst) {
            return Err(ProviderError::new(
                "AI_SESSION_DELETE_FAILED",
                "fake provider delete failed",
                409,
            ));
        }
        self.deletes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(provider_session_id.to_string());
        Ok(())
    }
}

fn seed_parent(state: &AppState, id: &str, side_chat: bool) -> AiSession {
    let actions = if side_chat {
        json!({ "sideChat": { "ephemeral": true }, "close": true })
    } else {
        json!({ "fork": true, "close": true })
    };
    let parent: AiSession = serde_json::from_value(json!({
        "id": id,
        "agent": "codex",
        "creationSource": "ai-session",
        "providerSessionId": format!("thread-{id}"),
        "actions": actions,
        "cwd": "/workspace",
        "status": "idle",
        "phase": "unknown",
        "startedAt": "2026-12-05T00:00:00.000Z",
        "updatedAt": "2026-12-05T00:00:00.000Z"
    }))
    .expect("parent session");
    state.ai_sessions.save(parent.clone()).expect("save parent");
    parent
}

fn install_provider(state: &AppState) -> Arc<FakeSideChatProvider> {
    let provider = Arc::new(FakeSideChatProvider::default());
    state
        .ai_session_controller
        .register_provider(provider.clone());
    provider
}

fn side_chat_uri(parent: &str) -> String {
    format!("/api/ai-sessions/{parent}/side-chats")
}

fn side_chat_delete_uri(parent: &str, side: &str) -> String {
    format!("/api/ai-sessions/{parent}/side-chats/{side}")
}

async fn delete_json(app: &Router, uri: &str) -> Response {
    app.clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(uri)
                .body(Body::empty())
                .expect("request"),
        )
        .await
        .expect("response")
}

#[tokio::test]
async fn side_chat_routes_create_query_retry_and_delete() {
    let (state, _root) = test_state();
    let provider = install_provider(&state);
    let parent = seed_parent(&state, "ses_0000000000001", true);
    let app = router(state.clone());

    let created = post_json(
        &app,
        &side_chat_uri(&parent.id),
        json!({ "clientRequestId": "request-1" }),
    )
    .await;
    assert_eq!(created.status(), StatusCode::OK);
    let created = body_json(created).await;
    assert_eq!(created["data"]["disposition"], "created");
    assert_eq!(created["data"]["parentAiSessionId"], parent.id);
    let side_id = created["data"]["aiSessionId"].as_str().unwrap().to_string();
    let side_provider_id = created["data"]["providerSessionId"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(side_provider_id, "thread-side-1");

    let active = body_json(get_json(&app, &side_chat_uri(&parent.id)).await).await;
    assert_eq!(active["data"]["items"].as_array().unwrap().len(), 1);
    assert_eq!(active["data"]["items"][0]["aiSessionId"], side_id);
    assert_eq!(active["data"]["items"][0]["parentAiSessionId"], parent.id);

    let retried = post_json(
        &app,
        &side_chat_uri(&parent.id),
        json!({ "clientRequestId": "request-1" }),
    )
    .await;
    assert_eq!(retried.status(), StatusCode::OK);
    let retried = body_json(retried).await;
    assert_eq!(retried["data"]["disposition"], "already-created");
    assert_eq!(retried["data"]["aiSessionId"], side_id);
    assert_eq!(provider.fork_count(), 1);

    let deleted = delete_json(
        &app,
        &side_chat_delete_uri(&parent.id, &side_id),
    )
    .await;
    assert_eq!(deleted.status(), StatusCode::OK);
    assert_eq!(body_json(deleted).await["data"]["disposition"], "deleted");
    assert_eq!(provider.deleted(), vec![side_provider_id]);
    assert!(state.ai_sessions.get(&side_id).is_none());
    let active = body_json(get_json(&app, &side_chat_uri(&parent.id)).await).await;
    assert!(active["data"]["items"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn side_chat_routes_reject_unknown_fields_nested_parents_and_unsupported_roots() {
    let (state, _root) = test_state();
    let provider = install_provider(&state);
    let parent = seed_parent(&state, "ses_0000000000001", true);
    let app = router(state.clone());

    let bad_request = post_json(
        &app,
        &side_chat_uri(&parent.id),
        json!({ "clientRequestId": "request-mode", "mode": "ephemeral" }),
    )
    .await;
    assert_eq!(bad_request.status(), StatusCode::BAD_REQUEST);
    assert_eq!(provider.fork_count(), 0);

    let unsupported = seed_parent(&state, "ses_0000000000002", false);
    let unsupported_response = post_json(
        &app,
        &side_chat_uri(&unsupported.id),
        json!({ "clientRequestId": "request-unsupported" }),
    )
    .await;
    assert_eq!(unsupported_response.status(), StatusCode::CONFLICT);
    assert_eq!(
        body_json(unsupported_response).await["error"]["code"],
        "AI_SESSION_SIDE_CHAT_UNSUPPORTED"
    );
    assert_eq!(provider.fork_count(), 0);

    let created = post_json(
        &app,
        &side_chat_uri(&parent.id),
        json!({ "clientRequestId": "request-parent" }),
    )
    .await;
    let side_id = body_json(created).await["data"]["aiSessionId"]
        .as_str()
        .unwrap()
        .to_string();
    let nested = post_json(
        &app,
        &side_chat_uri(&side_id),
        json!({ "clientRequestId": "request-nested" }),
    )
    .await;
    assert_eq!(nested.status(), StatusCode::CONFLICT);
    assert_eq!(
        body_json(nested).await["error"]["code"],
        "AI_SESSION_SIDE_CHAT_PARENT_INVALID"
    );
    assert_eq!(provider.fork_count(), 1);
}

#[tokio::test]
async fn side_chat_create_can_retry_after_a_provider_failure() {
    let (state, _root) = test_state();
    let provider = install_provider(&state);
    let parent = seed_parent(&state, "ses_0000000000001", true);
    let app = router(state.clone());

    provider.fail_fork.store(true, Ordering::SeqCst);
    let failed = post_json(
        &app,
        &side_chat_uri(&parent.id),
        json!({ "clientRequestId": "request-retry" }),
    )
    .await;
    assert_eq!(failed.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        body_json(failed).await["error"]["code"],
        "AI_SESSION_SIDE_CHAT_PROVIDER_UNAVAILABLE"
    );
    assert!(state.ai_sessions.side_chats_for_parent(&parent.id).is_empty());

    provider.fail_fork.store(false, Ordering::SeqCst);
    let created = post_json(
        &app,
        &side_chat_uri(&parent.id),
        json!({ "clientRequestId": "request-retry" }),
    )
    .await;
    assert_eq!(created.status(), StatusCode::OK);
    assert_eq!(body_json(created).await["data"]["disposition"], "created");
    assert_eq!(provider.fork_count(), 1);
}

#[tokio::test]
async fn side_chat_delete_failure_keeps_the_tab_and_a_retry_converges() {
    let (state, _root) = test_state();
    let provider = install_provider(&state);
    let parent = seed_parent(&state, "ses_0000000000001", true);
    let app = router(state.clone());
    let created = post_json(
        &app,
        &side_chat_uri(&parent.id),
        json!({ "clientRequestId": "request-delete" }),
    )
    .await;
    let side_id = body_json(created).await["data"]["aiSessionId"]
        .as_str()
        .unwrap()
        .to_string();

    provider.fail_delete.store(true, Ordering::SeqCst);
    let failed = delete_json(
        &app,
        &side_chat_delete_uri(&parent.id, &side_id),
    )
    .await;
    assert_eq!(failed.status(), StatusCode::CONFLICT);
    assert_eq!(
        body_json(failed).await["error"]["code"],
        "AI_SESSION_SIDE_CHAT_DELETE_FAILED"
    );
    assert!(state.ai_sessions.get(&side_id).is_some());
    let active = body_json(get_json(&app, &side_chat_uri(&parent.id)).await).await;
    assert_eq!(active["data"]["items"].as_array().unwrap().len(), 1);

    provider.fail_delete.store(false, Ordering::SeqCst);
    let deleted = delete_json(
        &app,
        &side_chat_delete_uri(&parent.id, &side_id),
    )
    .await;
    assert_eq!(deleted.status(), StatusCode::OK);
    assert_eq!(body_json(deleted).await["data"]["disposition"], "deleted");
    assert!(state.ai_sessions.get(&side_id).is_none());
    assert_eq!(provider.deleted(), vec!["thread-side-1"]);
}

#[tokio::test]
async fn closing_a_parent_deletes_side_chats_before_archiving_the_root() {
    let (state, _root) = test_state();
    let provider = install_provider(&state);
    let parent = seed_parent(&state, "ses_0000000000001", true);
    let app = router(state.clone());
    let created = post_json(
        &app,
        &side_chat_uri(&parent.id),
        json!({ "clientRequestId": "request-cascade" }),
    )
    .await;
    let side_id = body_json(created).await["data"]["aiSessionId"]
        .as_str()
        .unwrap()
        .to_string();

    state
        .close_ai_session_subtree(&parent.id)
        .await
        .expect("close parent");

    assert!(state.ai_sessions.get(&parent.id).is_none());
    assert!(state.ai_sessions.get(&side_id).is_none());
    assert_eq!(provider.deleted(), vec!["thread-side-1"]);
    assert_eq!(provider.archived(), vec!["thread-ses_0000000000001"]);
    assert!(state.ai_session_history.get(&side_id).is_none());
    assert_eq!(
        state
            .ai_session_history
            .list(None)
            .into_iter()
            .map(|item| item.id)
            .collect::<Vec<_>>(),
        vec![parent.id]
    );
}

#[tokio::test]
async fn app_server_reset_discards_side_chats_and_allows_a_fresh_retry() {
    let (state, _root) = test_state();
    let provider = install_provider(&state);
    let parent = seed_parent(&state, "ses_0000000000001", true);
    let app = router(state.clone());
    let created = post_json(
        &app,
        &side_chat_uri(&parent.id),
        json!({ "clientRequestId": "request-provider-reset" }),
    )
    .await;
    let side_id = body_json(created).await["data"]["aiSessionId"]
        .as_str()
        .unwrap()
        .to_string();

    assert_eq!(
        state
            .discard_ephemeral_side_chats_after_provider_disconnect()
            .await,
        1
    );
    assert!(state.ai_sessions.get(&side_id).is_none());
    assert_eq!(
        body_json(get_json(&app, &side_chat_uri(&parent.id)).await).await["data"]["items"]
            .as_array()
            .unwrap()
            .len(),
        0
    );

    let retried = post_json(
        &app,
        &side_chat_uri(&parent.id),
        json!({ "clientRequestId": "request-provider-reset" }),
    )
    .await;
    let retried_body = body_json(retried).await;
    assert_eq!(retried_body["data"]["disposition"], "created");
    assert_ne!(retried_body["data"]["aiSessionId"], side_id);
    assert_eq!(provider.fork_count(), 2);
}

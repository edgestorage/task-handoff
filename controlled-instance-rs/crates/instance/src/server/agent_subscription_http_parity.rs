use super::*;
use controlled_instance_ai_session::{
    AgentSubscriptionAccountDetails, AgentSubscriptionAdapter, AgentSubscriptionLoginInteraction,
    AgentSubscriptionModel, AgentSubscriptionModelPage, AgentSubscriptionNotification,
    AgentSubscriptionState, AgentSubscriptionStatus, AgentSubscriptionUsage,
    AgentSubscriptionUsageWindow, AiSessionControlProvider, ProviderError,
};
use controlled_instance_protocol::{AiSessionProviderCapability, EventEnvelope};
use std::sync::Mutex as StdMutex;
use tokio::sync::broadcast;

struct FakeAdapterState {
    status: AgentSubscriptionStatus,
    page: AgentSubscriptionModelPage,
    usage: AgentSubscriptionUsage,
    reload_status: Option<AgentSubscriptionStatus>,
    reload_busy: bool,
    reload_calls: usize,
}

struct FakeSubscriptionAdapter {
    sender: broadcast::Sender<AgentSubscriptionNotification>,
    state: StdMutex<FakeAdapterState>,
    calls: StdMutex<Vec<String>>,
}

impl FakeSubscriptionAdapter {
    fn new() -> Self {
        let (sender, _) = broadcast::channel(32);
        Self {
            sender,
            state: StdMutex::new(FakeAdapterState {
                status: AgentSubscriptionStatus {
                    state: AgentSubscriptionState::NotAuthenticated,
                    ..Default::default()
                },
                page: AgentSubscriptionModelPage {
                    models: vec![
                        AgentSubscriptionModel {
                            model_name: "GPT-5".to_string(),
                            model_upstream_name: "gpt-5".to_string(),
                            is_default: Some(true),
                            visible: Some(true),
                        },
                        AgentSubscriptionModel {
                            model_name: "Hidden".to_string(),
                            model_upstream_name: "hidden-model".to_string(),
                            is_default: None,
                            visible: Some(false),
                        },
                    ],
                    next_cursor: None,
                },
                usage: AgentSubscriptionUsage {
                    windows: vec![AgentSubscriptionUsageWindow {
                        id: Some("primary".to_string()),
                        used_percent: Some(12.0),
                        window_duration_minutes: Some(300),
                        resets_at: Some("2026-12-22T12:00:00.000Z".to_string()),
                    }],
                },
                reload_status: None,
                reload_busy: false,
                reload_calls: 0,
            }),
            calls: StdMutex::new(Vec::new()),
        }
    }

    fn set_status(&self, status: AgentSubscriptionStatus) {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .status = status;
    }

    fn set_page(&self, page: AgentSubscriptionModelPage) {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .page = page;
    }

    fn emit(&self, notification: AgentSubscriptionNotification) {
        let _ = self.sender.send(notification);
    }

    fn calls(&self) -> Vec<String> {
        self.calls
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn set_reload_busy(&self, busy: bool) {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .reload_busy = busy;
    }

    fn set_reload_status(&self, status: AgentSubscriptionStatus) {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .reload_status = Some(status);
    }

    fn reload_calls(&self) -> usize {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .reload_calls
    }

    fn record(&self, call: impl Into<String>) {
        self.calls
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(call.into());
    }
}

#[async_trait::async_trait]
impl AgentSubscriptionAdapter for FakeSubscriptionAdapter {
    async fn read_status(&self) -> Result<AgentSubscriptionStatus, ProviderError> {
        Ok(self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .status
            .clone())
    }

    fn subscribe(
        &self,
    ) -> Result<broadcast::Receiver<AgentSubscriptionNotification>, ProviderError> {
        Ok(self.sender.subscribe())
    }

    async fn start_login(&self) -> Result<AgentSubscriptionLoginInteraction, ProviderError> {
        self.record("startLogin");
        Ok(AgentSubscriptionLoginInteraction::DeviceCode {
            verification_url: "https://chatgpt.com/device".to_string(),
            user_code: "ABCD-EFGH".to_string(),
            expires_at: None,
        })
    }

    async fn cancel_login(&self) -> Result<(), ProviderError> {
        self.record("cancelLogin");
        Ok(())
    }

    async fn logout(&self) -> Result<(), ProviderError> {
        self.record("logout");
        self.set_status(AgentSubscriptionStatus {
            state: AgentSubscriptionState::NotAuthenticated,
            ..Default::default()
        });
        Ok(())
    }

    async fn list_models(
        &self,
        cursor: Option<&str>,
    ) -> Result<AgentSubscriptionModelPage, ProviderError> {
        self.record(format!("listModels:{}", cursor.unwrap_or_default()));
        Ok(self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .page
            .clone())
    }

    async fn read_usage(&self) -> Result<AgentSubscriptionUsage, ProviderError> {
        self.record("readUsage");
        Ok(self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .usage
            .clone())
    }

    async fn reload(&self) -> Result<AgentSubscriptionStatus, ProviderError> {
        self.record("reload");
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.reload_calls += 1;
        if state.reload_busy {
            return Err(ProviderError::new(
                "AGENT_SUBSCRIPTION_RELOAD_BUSY",
                "Codex shared process is busy.",
                409,
            ));
        }
        state.status = state.reload_status.clone().unwrap_or(AgentSubscriptionStatus {
            state: AgentSubscriptionState::Authenticated,
            reload_required: Some(false),
            ..Default::default()
        });
        Ok(state.status.clone())
    }
}

struct SubscriptionProvider(Arc<FakeSubscriptionAdapter>);

#[async_trait::async_trait]
impl AiSessionControlProvider for SubscriptionProvider {
    fn agent(&self) -> &str {
        "codex"
    }

    fn capability(&self) -> AiSessionProviderCapability {
        AiSessionProviderCapability {
            agent: "codex".to_string(),
            actions: Default::default(),
            permission_modes: Vec::new(),
            timeline: Default::default(),
            model_selection: None,
            reasoning_effort: None,
            hierarchy: None,
            mentions: None,
            subscription: None,
        }
    }

    fn subscription_adapter(&self) -> Option<Arc<dyn AgentSubscriptionAdapter>> {
        Some(self.0.clone())
    }
}

fn subscription_fixture() -> (AppState, tempfile::TempDir, Arc<FakeSubscriptionAdapter>) {
    let (state, root) = test_state();
    let adapter = Arc::new(FakeSubscriptionAdapter::new());
    state
        .ai_session_controller
        .register_provider(Arc::new(SubscriptionProvider(adapter.clone())));
    (state, root, adapter)
}

async fn json_request(
    app: &Router,
    method: Method,
    uri: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    let body = if let Some(body) = body {
        builder = builder.header(axum::http::header::CONTENT_TYPE, "application/json");
        Body::from(body.to_string())
    } else {
        Body::empty()
    };
    let response = app
        .clone()
        .oneshot(builder.body(body).expect("request"))
        .await
        .expect("response");
    let status = response.status();
    (status, body_json(response).await)
}

async fn next_subscription_event(
    receiver: &mut tokio::sync::broadcast::Receiver<EventEnvelope<Value>>,
) -> EventEnvelope<Value> {
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        loop {
            let event = receiver.recv().await.expect("event stream");
            if event.r#type == controlled_instance_protocol::AGENT_SUBSCRIPTION_EVENT_UPDATED {
                return event;
            }
        }
    })
    .await
    .expect("subscription event timeout")
}

#[tokio::test]
async fn subscription_snapshot_and_login_keep_device_codes_out_of_public_state() {
    let (state, _root, adapter) = subscription_fixture();
    let app = router(state.clone());
    let mut events = state.events.subscribe();

    let (status, initial) =
        json_request(&app, Method::GET, "/api/agent-subscriptions/codex", None).await;
    assert_eq!(status, StatusCode::OK, "{initial}");
    assert_eq!(initial["data"]["state"], "not-authenticated");
    assert_eq!(initial["data"]["loginPending"], false);
    assert_eq!(initial["data"]["revision"], 0);
    let stream_id = initial["data"]["streamId"]
        .as_str()
        .expect("stream id")
        .to_string();

    let (status, login) = json_request(
        &app,
        Method::POST,
        "/api/agent-subscriptions/codex/login",
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{login}");
    assert_eq!(login["data"]["interaction"]["kind"], "device-code");
    assert_eq!(login["data"]["interaction"]["userCode"], "ABCD-EFGH");

    let event = next_subscription_event(&mut events).await;
    assert_eq!(
        event.topic,
        controlled_instance_protocol::AGENT_SUBSCRIPTION_EVENT_TOPIC
    );
    assert_eq!(
        event
            .scope
            .as_ref()
            .and_then(|scope| scope.agent.as_deref()),
        Some("codex")
    );
    assert_eq!(event.payload["revision"], 1);
    assert_eq!(event.payload["loginPending"], true);
    assert!(event.payload.get("userCode").is_none());
    assert!(event.payload.get("verificationUrl").is_none());

    let (_, pending) =
        json_request(&app, Method::GET, "/api/agent-subscriptions/codex", None).await;
    assert_eq!(pending["data"]["streamId"], stream_id);
    assert_eq!(pending["data"]["loginPending"], true);
    assert!(pending["data"].get("userCode").is_none());
    assert!(pending["data"].get("verificationUrl").is_none());

    adapter.set_status(AgentSubscriptionStatus {
        state: AgentSubscriptionState::Authenticated,
        account: Some(AgentSubscriptionAccountDetails {
            email: Some("user@example.com".to_string()),
            plan_type: Some("plus".to_string()),
        }),
        ..Default::default()
    });
    adapter.emit(AgentSubscriptionNotification::Status(adapter_status(
        &adapter,
    )));
    let authenticated = next_subscription_event(&mut events).await;
    assert_eq!(authenticated.payload["revision"], 2);
    assert_eq!(authenticated.payload["state"], "authenticated");
    assert!(authenticated.payload.get("account").is_none());

    let (_, verified) =
        json_request(&app, Method::GET, "/api/agent-subscriptions/codex", None).await;
    assert_eq!(verified["data"]["state"], "authenticated");
    assert_eq!(verified["data"]["account"]["email"], "user@example.com");
    assert_eq!(verified["data"]["account"]["planType"], "plus");

    let (status, unsupported) =
        json_request(&app, Method::GET, "/api/agent-subscriptions/opencode", None).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        unsupported["error"]["code"],
        "AGENT_SUBSCRIPTION_UNSUPPORTED"
    );
    state.agent_subscriptions.dispose().await;
}

fn adapter_status(adapter: &FakeSubscriptionAdapter) -> AgentSubscriptionStatus {
    adapter
        .state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .status
        .clone()
}

#[tokio::test]
async fn subscription_catalog_usage_and_operations_advance_one_revisioned_stream() {
    let (state, _root, adapter) = subscription_fixture();
    let app = router(state.clone());
    let mut events = state.events.subscribe();

    let (_, initial) =
        json_request(&app, Method::GET, "/api/agent-subscriptions/codex", None).await;
    let stream_id = initial["data"]["streamId"]
        .as_str()
        .expect("stream id")
        .to_string();

    let (status, catalog) = json_request(
        &app,
        Method::GET,
        &format!("/api/agent-subscriptions/codex/models?streamId={stream_id}&modelsRevision=0"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{catalog}");
    assert_eq!(catalog["data"]["models"][0]["modelName"], "GPT-5");
    assert_eq!(catalog["data"]["models"][0]["modelUpstreamName"], "gpt-5");
    assert_eq!(catalog["data"]["models"][0]["isDefault"], true);
    assert_eq!(catalog["data"]["models"][0]["visible"], true);
    assert_eq!(catalog["data"]["models"][1]["visible"], false);

    adapter.emit(AgentSubscriptionNotification::ModelsInvalidated);
    let invalidation_event = next_subscription_event(&mut events).await;
    assert_eq!(invalidation_event.payload["revision"], 1);
    assert_eq!(invalidation_event.payload["modelsRevision"], 1);
    let (_, invalidation) =
        json_request(&app, Method::GET, "/api/agent-subscriptions/codex", None).await;
    assert_eq!(invalidation["data"]["revision"], 1);

    let (status, stale) = json_request(
        &app,
        Method::GET,
        &format!("/api/agent-subscriptions/codex/models?streamId={stream_id}&modelsRevision=0"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(stale["error"]["code"], "AGENT_SUBSCRIPTION_CATALOG_STALE");

    let (status, usage) = json_request(
        &app,
        Method::GET,
        "/api/agent-subscriptions/codex/usage",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{usage}");
    assert_eq!(usage["data"]["usageRevision"], 1);
    assert_eq!(usage["data"]["windows"][0]["usedPercent"], 12.0);

    let (_, repeated_usage) = json_request(
        &app,
        Method::GET,
        "/api/agent-subscriptions/codex/usage",
        None,
    )
    .await;
    assert_eq!(repeated_usage["data"]["usageRevision"], 1);
    let (_, after_usage) =
        json_request(&app, Method::GET, "/api/agent-subscriptions/codex", None).await;
    assert_eq!(after_usage["data"]["revision"], 2);

    adapter.set_status(AgentSubscriptionStatus {
        state: AgentSubscriptionState::Authenticated,
        account: Some(AgentSubscriptionAccountDetails {
            email: Some("user@example.com".to_string()),
            plan_type: None,
        }),
        ..Default::default()
    });
    let (_, recomputed) =
        json_request(&app, Method::GET, "/api/agent-subscriptions/codex", None).await;
    assert_eq!(recomputed["data"]["state"], "authenticated");

    let (status, reauth_required) = json_request(
        &app,
        Method::POST,
        "/api/agent-subscriptions/codex/login",
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(
        reauth_required["error"]["code"],
        "AGENT_SUBSCRIPTION_REAUTH_REQUIRED"
    );

    let (status, reauthorize) = json_request(
        &app,
        Method::POST,
        "/api/agent-subscriptions/codex/login",
        Some(json!({ "confirmReauthorize": true })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{reauthorize}");

    let (status, cancel) = json_request(
        &app,
        Method::POST,
        "/api/agent-subscriptions/codex/login/cancel",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{cancel}");
    assert_eq!(cancel["data"]["canceled"], true);

    let (status, logout) = json_request(
        &app,
        Method::POST,
        "/api/agent-subscriptions/codex/logout",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{logout}");
    assert_eq!(logout["data"]["snapshot"]["state"], "not-authenticated");
    assert_eq!(logout["data"]["snapshot"]["streamId"], stream_id);

    let calls = adapter
        .calls()
        .into_iter()
        .filter(|call| !call.starts_with("listModels") && call != "readUsage")
        .collect::<Vec<_>>();
    assert_eq!(calls, vec!["startLogin", "cancelLogin", "logout"]);
    state.agent_subscriptions.dispose().await;
}

#[tokio::test]
async fn subscription_reload_requires_confirmation_reports_busy_and_returns_snapshot() {
    let (state, _root, adapter) = subscription_fixture();
    let app = router(state.clone());

    adapter.set_status(AgentSubscriptionStatus {
        state: AgentSubscriptionState::Unverified,
        reload_required: Some(true),
        ..Default::default()
    });
    let (_, initial) =
        json_request(&app, Method::GET, "/api/agent-subscriptions/codex", None).await;
    assert_eq!(initial["data"]["reloadRequired"], true);
    let (status, unconfirmed) = json_request(
        &app,
        Method::POST,
        "/api/agent-subscriptions/codex/reload",
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(
        unconfirmed["error"]["code"],
        "AGENT_SUBSCRIPTION_RELOAD_CONFIRMATION_REQUIRED"
    );
    assert_eq!(adapter.reload_calls(), 0);

    adapter.set_reload_busy(true);
    let (status, busy) = json_request(
        &app,
        Method::POST,
        "/api/agent-subscriptions/codex/reload",
        Some(json!({"confirmReload": true})),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(busy["error"]["code"], "AGENT_SUBSCRIPTION_RELOAD_BUSY");
    assert_eq!(adapter.reload_calls(), 1);

    adapter.set_reload_busy(false);
    adapter.set_reload_status(AgentSubscriptionStatus {
        state: AgentSubscriptionState::Authenticated,
        account: Some(AgentSubscriptionAccountDetails {
            email: Some("user@example.com".to_string()),
            plan_type: Some("plus".to_string()),
        }),
        reload_required: Some(false),
        ..Default::default()
    });
    let (status, reloaded) = json_request(
        &app,
        Method::POST,
        "/api/agent-subscriptions/codex/reload",
        Some(json!({"confirmReload": true})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{reloaded}");
    assert_eq!(reloaded["data"]["snapshot"]["state"], "authenticated");
    assert_eq!(reloaded["data"]["snapshot"]["reloadRequired"], false);
    assert_eq!(adapter.reload_calls(), 2);
    state.agent_subscriptions.dispose().await;
}

#[tokio::test]
async fn subscription_catalog_diffs_report_upserts_removals_empty_and_reset_gaps() {
    let (state, _root, adapter) = subscription_fixture();
    let app = router(state.clone());

    let (_, page) = json_request(
        &app,
        Method::GET,
        "/api/agent-subscriptions/codex/models",
        None,
    )
    .await;
    let stream_id = page["data"]["streamId"]
        .as_str()
        .expect("stream id")
        .to_string();
    let mut events = state.events.subscribe();
    adapter.set_page(AgentSubscriptionModelPage {
        models: vec![
            AgentSubscriptionModel {
                model_name: "GPT-5".to_string(),
                model_upstream_name: "gpt-5".to_string(),
                is_default: Some(true),
                visible: Some(true),
            },
            AgentSubscriptionModel {
                model_name: "GPT-5.2".to_string(),
                model_upstream_name: "gpt-5.2".to_string(),
                is_default: Some(false),
                visible: Some(true),
            },
        ],
        next_cursor: None,
    });
    adapter.emit(AgentSubscriptionNotification::ModelsInvalidated);
    let _ = next_subscription_event(&mut events).await;

    let (status, diff) = json_request(
        &app,
        Method::GET,
        &format!("/api/agent-subscriptions/codex/models/diff?streamId={stream_id}&fromRevision=0"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{diff}");
    assert_eq!(diff["data"]["modelsRevision"], 1);
    assert_eq!(diff["data"]["upserted"].as_array().unwrap().len(), 1);
    assert_eq!(diff["data"]["upserted"][0]["modelUpstreamName"], "gpt-5.2");
    assert_eq!(diff["data"]["removed"][0], "hidden-model");

    let (status, empty) = json_request(
        &app,
        Method::GET,
        &format!("/api/agent-subscriptions/codex/models/diff?streamId={stream_id}&fromRevision=1"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{empty}");
    assert!(empty["data"]["upserted"].as_array().unwrap().is_empty());
    assert!(empty["data"]["removed"].as_array().unwrap().is_empty());

    let (status, wrong_stream) = json_request(
        &app,
        Method::GET,
        "/api/agent-subscriptions/codex/models/diff?streamId=ags_other&fromRevision=0",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(
        wrong_stream["error"]["code"],
        "AGENT_SUBSCRIPTION_CATALOG_STALE"
    );

    let (status, _missing) = json_request(
        &app,
        Method::GET,
        "/api/agent-subscriptions/codex/models/diff",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    adapter.emit(AgentSubscriptionNotification::ModelsInvalidated);
    let _ = next_subscription_event(&mut events).await;
    let (status, reset) = json_request(
        &app,
        Method::GET,
        &format!("/api/agent-subscriptions/codex/models/diff?streamId={stream_id}&fromRevision=0"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(
        reset["error"]["code"],
        "AGENT_SUBSCRIPTION_CATALOG_RESET_REQUIRED"
    );
    state.agent_subscriptions.dispose().await;
}

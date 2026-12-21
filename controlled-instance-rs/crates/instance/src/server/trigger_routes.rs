use super::{api_error, ApiEnvelope, AppState, JsonValueBody};
use crate::session_trigger_sources::resolve_session_trigger_source_ref;
use axum::{
    extract::{rejection::JsonRejection, Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use controlled_instance_protocol::{
    SessionTrigger, SessionTriggerApplyTemplateInput, SessionTriggerCreateInput,
    SessionTriggerDelta, SessionTriggerEventType, SessionTriggerLifecycle,
    SessionTriggerPropagationInput, SessionTriggerRunRequest, SessionTriggerSnapshot,
    SessionTriggerSourceBinding, SessionTriggerSourceBindingList, SessionTriggerState,
    SessionTriggerUpdateInput, SessionTriggerView, TriggerSessionChange,
    TriggerSessionChangedEvent, TriggerSourceEvent, TriggerSourceV2, TriggerTemplate,
    TriggerTemplateChange, TriggerTemplateChangedEvent, TriggerTemplateInput,
};
use controlled_instance_workspace::triggers::{
    project_trigger_v1_index, SessionTriggerExecutionError, SessionTriggerExecutionInput,
    SessionTriggerManualOutcome, SessionTriggerStoreError,
};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use tracing::warn;

pub(super) async fn list_templates(State(state): State<AppState>) -> Response {
    match state.session_trigger_store.template_snapshot() {
        Ok(snapshot) => Json(ApiEnvelope { data: snapshot }).into_response(),
        Err(error) => session_store_error(error),
    }
}

pub(super) async fn create_template(
    State(state): State<AppState>,
    payload: Result<JsonValueBody, JsonRejection>,
) -> Response {
    let body = match request_body(payload) {
        Ok(body) => body,
        Err(response) => return response,
    };
    let input = match parse::<TriggerTemplateInput>(&body) {
        Ok(input) => input,
        Err(response) => return response,
    };
    if let Err(response) = validate_template_input(&input) {
        return response;
    }
    match state.session_trigger_store.save_template(None, input) {
        Ok(result) => {
            publish_template_change(
                &state,
                &result.template,
                if result.created {
                    TriggerTemplateChange::Created
                } else {
                    TriggerTemplateChange::Updated
                },
            );
            Json(ApiEnvelope { data: result }).into_response()
        }
        Err(error) => session_store_error(error),
    }
}

pub(super) async fn update_template(
    State(state): State<AppState>,
    Path(template_id): Path<String>,
    payload: Result<JsonValueBody, JsonRejection>,
) -> Response {
    let body = match request_body(payload) {
        Ok(body) => body,
        Err(response) => return response,
    };
    let input = match parse::<TriggerTemplateInput>(&body) {
        Ok(input) => input,
        Err(response) => return response,
    };
    if let Err(response) = validate_template_input(&input) {
        return response;
    }
    match state
        .session_trigger_store
        .save_template(Some(template_id.as_str()), input)
    {
        Ok(result) => {
            publish_template_change(
                &state,
                &result.template,
                if result.created {
                    TriggerTemplateChange::Created
                } else {
                    TriggerTemplateChange::Updated
                },
            );
            Json(ApiEnvelope { data: result }).into_response()
        }
        Err(error) => session_store_error(error),
    }
}

pub(super) async fn delete_template(
    State(state): State<AppState>,
    Path(template_id): Path<String>,
) -> Response {
    match state.session_trigger_store.delete_template(&template_id) {
        Ok(Some(template)) => {
            publish_template_change(&state, &template, TriggerTemplateChange::Deleted);
            Json(ApiEnvelope {
                data: json!({ "deleted": true, "templateId": template.template_id }),
            })
            .into_response()
        }
        Ok(None) => api_error(
            StatusCode::NOT_FOUND,
            "TRIGGER_TEMPLATE_NOT_FOUND",
            "Trigger template not found.",
        ),
        Err(error) => session_store_error(error),
    }
}

pub(super) async fn list_source_bindings(State(state): State<AppState>) -> Response {
    let Ok(index) = state.session_trigger_store.load() else {
        return api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "TRIGGER_SOURCE_BINDINGS_UNAVAILABLE",
            "Session trigger source bindings could not be read.",
        );
    };
    let revision = state.session_trigger_store.revision().unwrap_or_default();
    let instance_id = state.session_trigger_store.instance_id().to_string();
    let bindings = index
        .session_triggers
        .into_iter()
        .filter(|trigger| {
            trigger.state == SessionTriggerState::Active
                && matches!(
                    trigger.source,
                    controlled_instance_protocol::TriggerSourceV2::Trigger(
                        controlled_instance_protocol::TriggerSource::AiSession { .. }
                    )
                )
                && trigger
                    .source_ref
                    .as_ref()
                    .is_some_and(|source_ref| source_ref.instance_id != instance_id)
        })
        .filter_map(|trigger| {
            Some(SessionTriggerSourceBinding {
                instance_id: instance_id.clone(),
                session_trigger_id: trigger.session_trigger_id,
                target_session_id: trigger.target.ai_session_id,
                source_ref: trigger.source_ref?,
                state: SessionTriggerState::Active,
                revision,
            })
        })
        .collect::<Vec<_>>();
    Json(ApiEnvelope {
        data: SessionTriggerSourceBindingList { revision, bindings },
    })
    .into_response()
}

pub(super) async fn receive_source_event(
    State(state): State<AppState>,
    payload: Result<JsonValueBody, JsonRejection>,
) -> Response {
    let body = match request_body(payload) {
        Ok(body) => body,
        Err(response) => return response,
    };
    let event = match parse::<TriggerSourceEvent>(&body) {
        Ok(event) => event,
        Err(response) => return response,
    };
    state
        .trigger_manager
        .handle_cross_instance_source_event(event);
    Json(ApiEnvelope {
        data: json!({ "accepted": true }),
    })
    .into_response()
}

pub(super) async fn list_template_candidates(
    State(state): State<AppState>,
    Path(template_id): Path<String>,
) -> Response {
    match state
        .session_trigger_store
        .template_candidates(&template_id)
    {
        Ok(candidates) => Json(ApiEnvelope { data: candidates }).into_response(),
        Err(error) => session_store_error(error),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TemplatePropagationRequest {
    definition_hash: String,
    items: Vec<Item>,
    #[serde(default)]
    include_forked: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    session_id: String,
    session_trigger_id: String,
}

pub(super) async fn propagate_template(
    State(state): State<AppState>,
    Path(template_id): Path<String>,
    payload: Result<JsonValueBody, JsonRejection>,
) -> Response {
    let body = match request_body(payload) {
        Ok(body) => body,
        Err(response) => return response,
    };
    let parsed = match parse::<TemplatePropagationRequest>(&body) {
        Ok(parsed) => parsed,
        Err(response) => return response,
    };
    if parsed.items.is_empty() || parsed.items.len() > 500 {
        return api_error(
            StatusCode::BAD_REQUEST,
            "TRIGGER_INVALID",
            "items must contain between 1 and 500 session triggers.",
        );
    }
    if parsed
        .items
        .iter()
        .any(|item| item.session_id.trim().is_empty() || item.session_trigger_id.trim().is_empty())
    {
        return api_error(
            StatusCode::BAD_REQUEST,
            "TRIGGER_INVALID",
            "Session and session trigger IDs are required.",
        );
    }
    let template = match state.session_trigger_store.get_template(&template_id) {
        Ok(Some(template)) => template,
        Ok(None) => {
            return api_error(
                StatusCode::NOT_FOUND,
                "TRIGGER_TEMPLATE_NOT_FOUND",
                "Trigger template not found.",
            )
        }
        Err(error) => return session_store_error(error),
    };
    if parsed.definition_hash != template.definition_hash {
        return api_error(
            StatusCode::CONFLICT,
            "TRIGGER_TEMPLATE_CHANGED",
            "The template changed before propagation.",
        );
    }
    let input = SessionTriggerPropagationInput {
        source: template.source.clone(),
        action: template.action.clone(),
        policy: Some(controlled_instance_protocol::TriggerPolicyInput {
            cooldown_ms: template.policy.cooldown_ms,
            max_concurrent_runs: Some(template.policy.max_concurrent_runs),
            when_busy: Some(template.policy.when_busy),
        }),
        definition_hash: parsed.definition_hash,
        template_name: Some(template.name.clone()),
        items: parsed
            .items
            .into_iter()
            .map(
                |item| controlled_instance_protocol::SessionTriggerPropagationItem {
                    session_id: item.session_id,
                    session_trigger_id: item.session_trigger_id,
                },
            )
            .collect(),
        include_forked: parsed.include_forked,
    };
    match state
        .session_trigger_store
        .propagate(&template.template_id, input)
    {
        Ok(result) => {
            for item in result.results.iter().filter(|item| item.updated) {
                if let Ok(Some(trigger)) = state
                    .session_trigger_store
                    .get_session_trigger(&item.session_trigger_id)
                {
                    publish_session_event(&state, &trigger, TriggerSessionChange::Updated);
                }
            }
            publish_legacy_snapshot(&state);
            Json(ApiEnvelope { data: result }).into_response()
        }
        Err(error) => session_store_error(error),
    }
}

pub(super) async fn list_session_triggers(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    Query(query): Query<SessionTriggerQuery>,
) -> Response {
    if let Some(since_revision) = query.since_revision.as_deref() {
        let Ok(since_revision) = since_revision.parse::<u64>() else {
            return api_error(
                StatusCode::BAD_REQUEST,
                "TRIGGER_SESSION_DELTA_INVALID",
                "sinceRevision must be a non-negative integer.",
            );
        };
        return match state
            .session_trigger_store
            .session_delta(&session_id, since_revision)
        {
            Ok(delta) => Json(ApiEnvelope {
                data: with_script_runtime_delta(&state, delta),
            })
            .into_response(),
            Err(error) => session_store_error(error),
        };
    }
    match state.session_trigger_store.session_snapshot(&session_id) {
        Ok(snapshot) => Json(ApiEnvelope {
            data: with_script_runtime_snapshot(&state, snapshot),
        })
        .into_response(),
        Err(error) => session_store_error(error),
    }
}

fn with_script_runtime_snapshot(
    state: &AppState,
    mut snapshot: SessionTriggerSnapshot,
) -> SessionTriggerSnapshot {
    snapshot.triggers = snapshot
        .triggers
        .into_iter()
        .map(|trigger| with_script_runtime(state, trigger))
        .collect();
    snapshot
}

fn with_script_runtime_delta(
    state: &AppState,
    mut delta: SessionTriggerDelta,
) -> SessionTriggerDelta {
    delta.upserts = delta
        .upserts
        .into_iter()
        .map(|trigger| with_script_runtime(state, trigger))
        .collect();
    delta
}

pub(crate) fn with_script_runtime(
    state: &AppState,
    mut view: SessionTriggerView,
) -> SessionTriggerView {
    if matches!(view.trigger.source, TriggerSourceV2::Script(_)) && view.script_runtime.is_none() {
        view.script_runtime = state
            .trigger_executor
            .script_runtime_snapshot(&view.trigger.session_trigger_id);
    }
    view
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SessionTriggerQuery {
    #[serde(default)]
    since_revision: Option<String>,
}

pub(super) async fn create_session_trigger(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    headers: HeaderMap,
    payload: Result<JsonValueBody, JsonRejection>,
) -> Response {
    let body = match request_body(payload) {
        Ok(body) => body,
        Err(response) => return response,
    };
    let mut input = match parse::<SessionTriggerCreateInput>(&body) {
        Ok(input) => input,
        Err(response) => return response,
    };
    if input.target.ai_session_id != session_id {
        return api_error(
            StatusCode::BAD_REQUEST,
            "TRIGGER_TARGET_MISMATCH",
            "The target session does not match the route session.",
        );
    }
    if let Err(response) = validate_session_trigger_input(
        &input.name,
        input.description.as_deref(),
        &input.action.prompt_template,
        input.max_runs,
    ) {
        return response;
    }
    input.source_ref = match resolve_source_ref(
        &state,
        &session_id,
        &input.source,
        input.source_ref,
        trusted_source_request(&state, &headers),
    ) {
        Ok(source_ref) => source_ref,
        Err(response) => return response,
    };
    match state.session_trigger_store.create_session_trigger(
        input,
        None,
        Some(SessionTriggerLifecycle::Temporary),
        true,
    ) {
        Ok(result) => {
            if result.created {
                publish_session_change(&state, &result.trigger, TriggerSessionChange::Created);
            }
            Json(ApiEnvelope { data: result }).into_response()
        }
        Err(error) => session_store_error(error),
    }
}

pub(super) async fn apply_template(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    headers: HeaderMap,
    payload: Result<JsonValueBody, JsonRejection>,
) -> Response {
    let body = match request_body(payload) {
        Ok(body) => body,
        Err(response) => return response,
    };
    let Some(template_id) = body
        .get("templateId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return api_error(
            StatusCode::BAD_REQUEST,
            "TRIGGER_TEMPLATE_ID_REQUIRED",
            "templateId is required.",
        );
    };
    let input = match parse::<SessionTriggerApplyTemplateInput>(&body) {
        Ok(input) => input,
        Err(response) => return response,
    };
    if input.target.ai_session_id != session_id {
        return api_error(
            StatusCode::BAD_REQUEST,
            "TRIGGER_TARGET_MISMATCH",
            "The target session does not match the route session.",
        );
    }
    let template = match state.session_trigger_store.get_template(template_id) {
        Ok(Some(template)) => template,
        Ok(None) => {
            return api_error(
                StatusCode::NOT_FOUND,
                "TRIGGER_TEMPLATE_NOT_FOUND",
                &format!("Trigger template {template_id} was not found."),
            )
        }
        Err(error) => return session_store_error(error),
    };
    let mut input = input;
    input.source_ref = match resolve_source_ref(
        &state,
        &session_id,
        &template.source,
        input.source_ref,
        trusted_source_request(&state, &headers),
    ) {
        Ok(source_ref) => source_ref,
        Err(response) => return response,
    };
    match state
        .session_trigger_store
        .apply_template(&template.template_id, input)
    {
        Ok(result) => {
            if result.created {
                publish_session_change(&state, &result.trigger, TriggerSessionChange::Created);
            }
            Json(ApiEnvelope { data: result }).into_response()
        }
        Err(error) => session_store_error(error),
    }
}

pub(super) async fn list_session_runs(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
) -> Response {
    let triggers = match state
        .session_trigger_store
        .list_session_triggers(&session_id)
    {
        Ok(triggers) => triggers,
        Err(error) => return session_store_error(error),
    };
    let ids = triggers
        .iter()
        .map(|trigger| trigger.session_trigger_id.as_str())
        .collect::<HashSet<_>>();
    match state.session_trigger_store.load() {
        Ok(index) => Json(ApiEnvelope {
            data: index
                .runs
                .into_iter()
                .filter(|run| ids.contains(run.session_trigger_id.as_str()))
                .collect::<Vec<_>>(),
        })
        .into_response(),
        Err(error) => session_store_error(error),
    }
}

pub(super) async fn update_session_trigger(
    State(state): State<AppState>,
    Path((session_id, session_trigger_id)): Path<(String, String)>,
    headers: HeaderMap,
    payload: Result<JsonValueBody, JsonRejection>,
) -> Response {
    let current = match session_trigger_for_route(&state, &session_id, &session_trigger_id) {
        Ok(trigger) => trigger,
        Err(response) => return response,
    };
    let body = match request_body(payload) {
        Ok(body) => body,
        Err(response) => return response,
    };
    let input = match parse::<SessionTriggerUpdateInput>(&body) {
        Ok(input) => input,
        Err(response) => return response,
    };
    if input
        .name
        .as_deref()
        .is_some_and(|name| name.trim().is_empty() || name.chars().count() > 160)
        || input
            .action
            .as_ref()
            .is_some_and(|action| action.prompt_template.trim().is_empty())
        || input.max_runs.is_some_and(|max_runs| max_runs == 0)
    {
        return api_error(
            StatusCode::BAD_REQUEST,
            "TRIGGER_INVALID",
            "Invalid session trigger update.",
        );
    }
    let source = input
        .source
        .clone()
        .unwrap_or_else(|| current.source.clone());
    if matches!(
        source,
        controlled_instance_protocol::TriggerSourceV2::Trigger(
            controlled_instance_protocol::TriggerSource::AiSession { .. }
        )
    ) {
        if let Err(response) = resolve_source_ref(
            &state,
            &session_id,
            &source,
            current.source_ref.clone(),
            trusted_source_request(&state, &headers),
        ) {
            return response;
        }
    }
    match state
        .session_trigger_store
        .update_session_trigger(&current.session_trigger_id, input)
    {
        Ok(Some(updated)) => {
            publish_session_change(&state, &updated, TriggerSessionChange::Updated);
            Json(ApiEnvelope { data: updated }).into_response()
        }
        Ok(None) => session_trigger_not_found(),
        Err(error) => session_store_error(error),
    }
}

fn resolve_source_ref(
    state: &AppState,
    session_id: &str,
    source: &controlled_instance_protocol::TriggerSourceV2,
    requested: Option<controlled_instance_protocol::TriggerSourceRef>,
    allow_cross_instance: bool,
) -> Result<Option<controlled_instance_protocol::TriggerSourceRef>, Response> {
    let target_story_id = state
        .ai_sessions
        .get(session_id)
        .and_then(|session| session.story_id);
    resolve_session_trigger_source_ref(
        state.session_trigger_store.instance_id(),
        session_id,
        target_story_id.as_deref(),
        source,
        requested,
        allow_cross_instance,
        |session_id| {
            state
                .ai_sessions
                .get(session_id)
                .map(|session| (Some(session.id.clone()), session.story_id.clone()))
        },
        |session_id| {
            state.ai_sessions.get(session_id).is_some_and(|session| {
                state
                    .ai_session_controller
                    .timeline_capabilities()
                    .live_item_agents
                    .iter()
                    .any(|agent| agent == &session.agent)
            })
        },
    )
    .map_err(|error| {
        api_error(
            StatusCode::from_u16(error.status_code).unwrap_or(StatusCode::BAD_REQUEST),
            error.code,
            &error.message,
        )
    })
}

fn trusted_source_request(state: &AppState, headers: &HeaderMap) -> bool {
    if state.config.control_mode != crate::config::ControlMode::Controlled {
        return false;
    }
    let Some(expected) = state.config.registration_token.as_deref() else {
        return false;
    };
    let Some(actual) = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return false;
    };
    super::tokens_match(expected, actual)
}

pub(super) async fn delete_session_trigger(
    State(state): State<AppState>,
    Path((session_id, session_trigger_id)): Path<(String, String)>,
) -> Response {
    let current = match session_trigger_for_route(&state, &session_id, &session_trigger_id) {
        Ok(trigger) => trigger,
        Err(response) => return response,
    };
    match state
        .session_trigger_store
        .remove_session_trigger(&current.session_trigger_id)
    {
        Ok(Some(removed)) => {
            publish_session_change(&state, &removed, TriggerSessionChange::Removed);
            Json(ApiEnvelope {
                data: json!({ "deleted": true, "sessionTriggerId": removed.session_trigger_id }),
            })
            .into_response()
        }
        Ok(None) => session_trigger_not_found(),
        Err(error) => session_store_error(error),
    }
}

pub(super) async fn cancel_session_trigger(
    State(state): State<AppState>,
    Path((session_id, session_trigger_id)): Path<(String, String)>,
) -> Response {
    let current = match session_trigger_for_route(&state, &session_id, &session_trigger_id) {
        Ok(trigger) => trigger,
        Err(response) => return response,
    };
    match state.session_trigger_store.update_session_trigger(
        &current.session_trigger_id,
        SessionTriggerUpdateInput {
            state: Some(SessionTriggerState::Cancelled),
            ..SessionTriggerUpdateInput::default()
        },
    ) {
        Ok(Some(updated)) => {
            publish_session_change(&state, &updated, TriggerSessionChange::Updated);
            Json(ApiEnvelope { data: updated }).into_response()
        }
        Ok(None) => session_trigger_not_found(),
        Err(error) => session_store_error(error),
    }
}

pub(super) async fn run_session_trigger(
    State(state): State<AppState>,
    Path((session_id, session_trigger_id)): Path<(String, String)>,
    payload: Result<JsonValueBody, JsonRejection>,
) -> Response {
    let trigger = match session_trigger_for_route(&state, &session_id, &session_trigger_id) {
        Ok(trigger) => trigger,
        Err(response) => return response,
    };
    let body = match request_body(payload) {
        Ok(body) => body,
        Err(response) => return response,
    };
    let input = match parse::<SessionTriggerRunRequest>(&body) {
        Ok(input) => input,
        Err(response) => return response,
    };
    let defer_while_busy = input.defer_while_busy.unwrap_or(false);
    match execute_manual_session_trigger(&state, trigger, input, defer_while_busy, false).await {
        Ok(data) => Json(ApiEnvelope { data }).into_response(),
        Err(response) => response,
    }
}

pub(super) async fn execute_manual_session_trigger(
    state: &AppState,
    trigger: SessionTrigger,
    input: SessionTriggerRunRequest,
    defer_while_busy: bool,
    legacy_v1: bool,
) -> Result<Value, Response> {
    let result = state
        .trigger_manager
        .execute_session_trigger_manual(
            SessionTriggerExecutionInput {
                trigger,
                event_type: SessionTriggerEventType::Manual,
                event_key: None,
                event_summary: input.event_summary,
                prompt_override: input.prompt_override,
                source_event_id: input.source_event_id,
                source_cursor: input.source_cursor,
            },
            defer_while_busy,
            legacy_v1,
        )
        .await;
    match result {
        Ok(SessionTriggerManualOutcome::Run(result)) => Ok(json!({
            "trigger": result.trigger,
            "run": result.run,
            "result": result.result,
        })),
        Ok(SessionTriggerManualOutcome::Skipped { trigger, run }) => Ok(json!({
            "trigger": trigger,
            "run": run,
            "result": Value::Null,
        })),
        Ok(SessionTriggerManualOutcome::Deferred {
            trigger,
            since,
            updated_at,
        }) => Ok(json!({
            "trigger": trigger,
            "deferred": {
                "since": since,
                "updatedAt": updated_at,
            },
        })),
        Err(error) => Err(session_trigger_execution_error_response(error)),
    }
}

fn session_trigger_execution_error_response(error: SessionTriggerExecutionError) -> Response {
    api_error(
        StatusCode::from_u16(error.status_code).unwrap_or(StatusCode::BAD_REQUEST),
        &error.code,
        &error.message,
    )
}

fn request_body(payload: Result<JsonValueBody, JsonRejection>) -> Result<Value, Response> {
    payload.map(|JsonValueBody(body)| body).map_err(|error| {
        api_error(
            StatusCode::BAD_REQUEST,
            "TRIGGER_INVALID",
            &error.body_text(),
        )
    })
}

fn parse<T: DeserializeOwned>(body: &Value) -> Result<T, Response> {
    serde_json::from_value(body.clone()).map_err(|error| {
        api_error(
            StatusCode::BAD_REQUEST,
            "TRIGGER_INVALID",
            &format!("Invalid trigger request: {error}"),
        )
    })
}

fn validate_template_input(input: &TriggerTemplateInput) -> Result<(), Response> {
    if input.name.trim().is_empty() || input.name.chars().count() > 160 {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "TRIGGER_TEMPLATE_INVALID",
            "A trigger template name is required.",
        ));
    }
    if input
        .description
        .as_deref()
        .is_some_and(|description| description.chars().count() > 1_000)
    {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "TRIGGER_TEMPLATE_INVALID",
            "The trigger template description is too long.",
        ));
    }
    if input.source.is_none() {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "TRIGGER_TEMPLATE_INVALID",
            "A trigger source is required.",
        ));
    }
    validate_session_trigger_input(
        &input.name,
        input.description.as_deref(),
        &input.action.prompt_template,
        None,
    )
}

fn validate_session_trigger_input(
    name: &str,
    description: Option<&str>,
    prompt_template: &str,
    max_runs: Option<u32>,
) -> Result<(), Response> {
    if name.trim().is_empty() || name.chars().count() > 160 {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "TRIGGER_INVALID",
            "A session trigger name is required.",
        ));
    }
    if description.is_some_and(|description| description.chars().count() > 1_000) {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "TRIGGER_INVALID",
            "The session trigger description is too long.",
        ));
    }
    if prompt_template.trim().is_empty() || prompt_template.chars().count() > 20_000 {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "TRIGGER_INVALID",
            "A trigger prompt template is required.",
        ));
    }
    if max_runs.is_some_and(|max_runs| max_runs == 0) {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "TRIGGER_INVALID",
            "maxRuns must be a positive integer.",
        ));
    }
    Ok(())
}

fn session_trigger_for_route(
    state: &AppState,
    session_id: &str,
    session_trigger_id: &str,
) -> Result<SessionTrigger, Response> {
    match state
        .session_trigger_store
        .get_session_trigger(session_trigger_id)
    {
        Ok(Some(trigger)) if trigger.target.ai_session_id == session_id => Ok(trigger),
        Ok(_) => Err(session_trigger_not_found()),
        Err(error) => Err(session_store_error(error)),
    }
}

fn session_trigger_not_found() -> Response {
    api_error(
        StatusCode::NOT_FOUND,
        "TRIGGER_SESSION_TRIGGER_NOT_FOUND",
        "Session trigger not found.",
    )
}

pub(super) fn session_store_error(error: SessionTriggerStoreError) -> Response {
    let status =
        StatusCode::from_u16(error.status_code()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    api_error(status, error.code(), &error.to_string())
}

pub(super) fn publish_template_change(
    state: &AppState,
    template: &TriggerTemplate,
    change: TriggerTemplateChange,
) {
    let event = TriggerTemplateChangedEvent {
        instance_id: Some(state.session_trigger_store.instance_id().to_string()),
        template_id: template.template_id.clone(),
        definition_hash: template.definition_hash.clone(),
        revision: state.session_trigger_store.revision().unwrap_or_default(),
        change,
    };
    state.events.publish(
        "trigger.template.changed",
        serde_json::to_value(event).unwrap_or(Value::Null),
    );
    publish_legacy_snapshot(state);
}

pub(crate) fn publish_session_change(
    state: &AppState,
    trigger: &SessionTrigger,
    change: TriggerSessionChange,
) {
    publish_session_event(state, trigger, change);
    publish_legacy_snapshot(state);
}

fn publish_session_event(state: &AppState, trigger: &SessionTrigger, change: TriggerSessionChange) {
    let event = TriggerSessionChangedEvent {
        instance_id: state.session_trigger_store.instance_id().to_string(),
        session_id: trigger.target.ai_session_id.clone(),
        session_trigger_id: trigger.session_trigger_id.clone(),
        template_id: trigger
            .template_ref
            .as_ref()
            .map(|template| template.template_id.clone()),
        source_ref: trigger.source_ref.clone(),
        revision: state.session_trigger_store.revision().unwrap_or_default(),
        change,
        state: Some(trigger.state),
        lifecycle: Some(trigger.lifecycle),
        session_active: state
            .session_trigger_store
            .has_active_session_triggers(&trigger.target.ai_session_id)
            .ok(),
        max_runs: trigger.max_runs,
        runs_accepted: Some(trigger.runs_accepted),
        expires_at: trigger.expires_at.clone(),
    };
    state.events.publish(
        "trigger.session.changed",
        serde_json::to_value(event).unwrap_or(Value::Null),
    );
}

pub(super) fn publish_legacy_snapshot(state: &AppState) {
    match state.session_trigger_store.load() {
        Ok(index) => {
            let projection =
                project_trigger_v1_index(&index, state.session_trigger_store.instance_id());
            state.events.publish(
                "trigger.updated",
                serde_json::to_value(projection).unwrap_or(Value::Null),
            );
        }
        Err(error) => warn!(%error, "failed to publish the legacy trigger projection"),
    }
}

use super::{api_error, ApiEnvelope, AppState, FastifyQuery, JsonValueBody};
use axum::{
    extract::{rejection::JsonRejection, Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use controlled_instance_ai_session::ProviderError;
use controlled_instance_protocol::{
    AgentSubscriptionCatalogDiffQuery, AgentSubscriptionCatalogQuery,
    AgentSubscriptionLoginStartInput, AgentSubscriptionReloadInput,
};
use serde_json::Value;

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/agent-subscriptions/{agent}", get(snapshot))
        .route("/api/agent-subscriptions/{agent}/login", post(start_login))
        .route(
            "/api/agent-subscriptions/{agent}/login/cancel",
            post(cancel_login),
        )
        .route("/api/agent-subscriptions/{agent}/reload", post(reload))
        .route("/api/agent-subscriptions/{agent}/logout", post(logout))
        .route(
            "/api/agent-subscriptions/{agent}/models/diff",
            get(models_diff),
        )
        .route("/api/agent-subscriptions/{agent}/models", get(models))
        .route("/api/agent-subscriptions/{agent}/usage", get(usage))
}

async fn snapshot(State(state): State<AppState>, Path(agent): Path<String>) -> Response {
    match state.agent_subscriptions.snapshot(&agent).await {
        Ok(data) => Json(ApiEnvelope { data }).into_response(),
        Err(error) => provider_error(error),
    }
}

async fn start_login(
    State(state): State<AppState>,
    Path(agent): Path<String>,
    payload: Result<JsonValueBody, JsonRejection>,
) -> Response {
    let JsonValueBody(body) = match payload {
        Ok(body) => body,
        Err(error) => {
            let status = if error.status().is_client_error() {
                error.status()
            } else {
                StatusCode::BAD_REQUEST
            };
            return api_error(
                status,
                "AGENT_SUBSCRIPTION_REQUEST_INVALID",
                &error.body_text(),
            );
        }
    };
    let input: AgentSubscriptionLoginStartInput = match serde_json::from_value(body) {
        Ok(input) => input,
        Err(error) => {
            return api_error(
                StatusCode::BAD_REQUEST,
                "AGENT_SUBSCRIPTION_REQUEST_INVALID",
                &format!("Invalid agent subscription request: {error}"),
            );
        }
    };
    match state.agent_subscriptions.start_login(&agent, input).await {
        Ok(data) => Json(ApiEnvelope { data }).into_response(),
        Err(error) => provider_error(error),
    }
}

async fn cancel_login(State(state): State<AppState>, Path(agent): Path<String>) -> Response {
    match state.agent_subscriptions.cancel_login(&agent).await {
        Ok(data) => Json(ApiEnvelope { data }).into_response(),
        Err(error) => provider_error(error),
    }
}

async fn reload(
    State(state): State<AppState>,
    Path(agent): Path<String>,
    payload: Result<JsonValueBody, JsonRejection>,
) -> Response {
    let JsonValueBody(body) = match payload {
        Ok(body) => body,
        Err(error) => {
            let status = if error.status().is_client_error() {
                error.status()
            } else {
                StatusCode::BAD_REQUEST
            };
            return api_error(
                status,
                "AGENT_SUBSCRIPTION_REQUEST_INVALID",
                &error.body_text(),
            );
        }
    };
    let input: AgentSubscriptionReloadInput = match serde_json::from_value(body) {
        Ok(input) => input,
        Err(error) => {
            return api_error(
                StatusCode::BAD_REQUEST,
                "AGENT_SUBSCRIPTION_REQUEST_INVALID",
                &format!("Invalid agent subscription request: {error}"),
            );
        }
    };
    match state.agent_subscriptions.reload(&agent, input).await {
        Ok(data) => Json(ApiEnvelope { data }).into_response(),
        Err(error) => provider_error(error),
    }
}

async fn logout(State(state): State<AppState>, Path(agent): Path<String>) -> Response {
    match state.agent_subscriptions.logout(&agent).await {
        Ok(data) => Json(ApiEnvelope { data }).into_response(),
        Err(error) => provider_error(error),
    }
}

async fn models_diff(
    State(state): State<AppState>,
    Path(agent): Path<String>,
    FastifyQuery(query): FastifyQuery,
) -> Response {
    let Some(from_revision) = query.get("fromRevision").and_then(query_revision) else {
        return api_error(
            StatusCode::BAD_REQUEST,
            "AGENT_SUBSCRIPTION_REQUEST_INVALID",
            "fromRevision is required for model catalog diffs.",
        );
    };
    let input = AgentSubscriptionCatalogDiffQuery {
        stream_id: query_text(query.get("streamId"), 240),
        from_revision,
    };
    match state.agent_subscriptions.models_diff(&agent, input).await {
        Ok(data) => Json(ApiEnvelope { data }).into_response(),
        Err(error) => provider_error(error),
    }
}

async fn models(
    State(state): State<AppState>,
    Path(agent): Path<String>,
    FastifyQuery(query): FastifyQuery,
) -> Response {
    match state
        .agent_subscriptions
        .models(&agent, catalog_query(&query))
        .await
    {
        Ok(data) => Json(ApiEnvelope { data }).into_response(),
        Err(error) => provider_error(error),
    }
}

async fn usage(State(state): State<AppState>, Path(agent): Path<String>) -> Response {
    match state.agent_subscriptions.usage(&agent).await {
        Ok(data) => Json(ApiEnvelope { data }).into_response(),
        Err(error) => provider_error(error),
    }
}

fn provider_error(error: ProviderError) -> Response {
    let status =
        StatusCode::from_u16(error.status_code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    api_error(status, &error.code, &error.message)
}

fn catalog_query(query: &serde_json::Map<String, Value>) -> AgentSubscriptionCatalogQuery {
    AgentSubscriptionCatalogQuery {
        cursor: query_text(query.get("cursor"), 4096),
        stream_id: query_text(query.get("streamId"), 240),
        models_revision: query.get("modelsRevision").and_then(query_revision),
    }
}

fn query_text(value: Option<&Value>, max: usize) -> Option<String> {
    let Value::String(value) = value? else {
        return None;
    };
    let value = value.trim();
    if value.is_empty() || value.chars().count() > max {
        return None;
    }
    Some(value.to_string())
}

fn query_revision(value: &Value) -> Option<u64> {
    match value {
        Value::Number(number) => number.as_u64(),
        Value::String(value) => {
            if value.is_empty() {
                return None;
            }
            let number = super::parse_js_number(value)?;
            if !number.is_finite()
                || number < 0.0
                || number.fract() != 0.0
                || number > 9_007_199_254_740_991.0
            {
                return None;
            }
            Some(number as u64)
        }
        _ => None,
    }
}

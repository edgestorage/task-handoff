use crate::{
    browser_control::{BrowserAccessDecision, BrowserControlError},
    state::AppState,
    story_tools::StoryToolError,
};
use controlled_instance_ai_session::AiSession;
use controlled_instance_protocol::{
    AiSessionAgentToolName, EMBEDDED_BROWSER_ACCESS_WAIT_MS,
    EMBEDDED_BROWSER_CHANNEL_PROTOCOL_VERSION, EMBEDDED_BROWSER_SOURCE_READY_WAIT_MS,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EmptyInput {}

pub async fn invoke(
    state: &AppState,
    session: &AiSession,
    tool: AiSessionAgentToolName,
    arguments: Value,
    _request_id: &str,
) -> Result<Value, StoryToolError> {
    if tool != AiSessionAgentToolName::BrowserCdpAccess {
        return Err(tool_error(
            "BROWSER_TOOL_UNSUPPORTED",
            "The requested tool is not a browser tool.",
        ));
    }
    let arguments = if arguments.is_null() {
        Value::Object(Default::default())
    } else {
        arguments
    };
    serde_json::from_value::<EmptyInput>(arguments).map_err(|_| {
        tool_error(
            "BROWSER_TOOL_ARGUMENTS_INVALID",
            "browser_cdp_access does not accept arguments.",
        )
    })?;

    if !state.browser_control.access().active {
        if let Some(request) = state.browser_control.request_instance_access_for(
            &session.id,
            session.last_message_control_plane_id.as_deref(),
        ) {
            // Approval lives in the Control Plane action inbox, so the request
            // must reach the instance event stream immediately rather than wait
            // for the next HTTP route to drain the browser event queue.
            crate::browser_control_routes::publish_browser_events(state);
            let decision = state
                .browser_control
                .wait_for_access_decision(
                    &request.request_ref,
                    Duration::from_millis(EMBEDDED_BROWSER_ACCESS_WAIT_MS),
                )
                .await;
            match decision {
                BrowserAccessDecision::Granted(_) => {}
                BrowserAccessDecision::Pending(view) => {
                    let expires_in_seconds = seconds_until(&view.expires_at);
                    return Ok(json!({
                        "status": "pending",
                        "requestRef": view.request_ref,
                        "expiresAt": view.expires_at,
                        "expiresInSeconds": expires_in_seconds,
                        "message": "Approve Agent browser access for this controlled instance in the approval center, then call browser_cdp_access again.",
                    }));
                }
                BrowserAccessDecision::Denied(view) => {
                    return Ok(json!({
                        "status": "denied",
                        "requestRef": view.request_ref,
                        "message": "The user denied Agent browser access for this controlled instance.",
                    }));
                }
                BrowserAccessDecision::Expired(view) => {
                    return Ok(json!({
                        "status": "expired",
                        "requestRef": view.request_ref,
                        "message": "The browser access approval expired. Call browser_cdp_access again to request a new approval.",
                    }));
                }
            }
        }
    }

    if !state.browser_control.access().active {
        return Err(tool_error(
            "BROWSER_AUTHORIZATION_REQUIRED",
            "Browser automation requires manual authorization or is disabled by policy.",
        ));
    }
    if state.browser_control.list_sources().is_empty() {
        state.browser_control.request_cdp_source_ensure();
        crate::browser_control_routes::publish_browser_events(state);
        let ready = state
            .browser_control
            .wait_for_ready_source(Duration::from_millis(EMBEDDED_BROWSER_SOURCE_READY_WAIT_MS))
            .await;
        if !ready {
            return Err(StoryToolError::new(
                "BROWSER_SOURCE_UNAVAILABLE",
                "The desktop browser source did not become ready. Keep a Control Plane window open and call browser_cdp_access again.",
                503,
            ));
        }
    }

    let (token, expires_at) = state
        .browser_control
        .issue_cdp_token(&session.id)
        .map_err(browser_error)?;
    let expires_in_seconds = (expires_at - chrono::Utc::now()).num_seconds().max(0);
    Ok(json!({
        "status": "granted",
        "httpEndpoint": state.browser_cdp_http_endpoint(),
        "token": token,
        "expiresAt": expires_at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        "expiresInSeconds": expires_in_seconds,
        "protocolVersion": EMBEDDED_BROWSER_CHANNEL_PROTOCOL_VERSION,
    }))
}

fn seconds_until(expires_at: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(expires_at)
        .map(|value| {
            (value.with_timezone(&chrono::Utc) - chrono::Utc::now())
                .num_seconds()
                .max(0)
        })
        .unwrap_or(0)
}

fn browser_error(error: BrowserControlError) -> StoryToolError {
    StoryToolError::new(error.code, error.message, error.status_code)
}

fn tool_error(code: impl Into<String>, message: impl Into<String>) -> StoryToolError {
    StoryToolError::new(code, message, 409)
}

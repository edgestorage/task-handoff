use std::fs;
use std::path::{Path as FsPath, PathBuf};

use axum::{
    body::Body,
    extract::{Path, State},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::json;

use crate::{
    mini_app_bridge::MiniAppBridgeError,
    mini_apps::{
        MiniAppPackageError, MiniAppPackageErrorCode, MiniAppPackageGcInput, MiniAppPackageSource,
    },
    state::AppState,
};
use controlled_instance_protocol::{
    MiniAppBridgeAiSessionCreateInput, MiniAppBridgeAiSessionListInput,
    MiniAppBridgeAiSessionReadInput, MiniAppBridgeAiSessionTurnReadInput, MiniAppBridgeBinding,
    MiniAppBridgeErrorCode, MiniAppBridgeFileReadInput, MiniAppBridgeScriptExecuteInput,
    MiniAppBridgeScriptRunInput,
};

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/internal/node-agent/mini-apps/prepare",
            post(prepare_revision),
        )
        .route(
            "/api/internal/node-agent/mini-apps/gc",
            post(collect_garbage),
        )
        .route(
            "/api/internal/node-agent/mini-apps/frontends/{digest}",
            get(frontend_delivery),
        )
        .route(
            "/api/internal/node-agent/mini-apps/frontends/{digest}/files/{*path}",
            get(frontend_file),
        )
        .route(
            "/api/internal/node-agent/mini-apps/{app_id}/bridge/sessions",
            post(start_bridge_session),
        )
        .route(
            "/api/internal/node-agent/mini-apps/{app_id}/bridge/sessions/{session_id}/files/read",
            post(read_bridge_file),
        )
        .route(
            "/api/internal/node-agent/mini-apps/{app_id}/bridge/sessions/{session_id}/ai-sessions/list",
            post(list_bridge_ai_sessions),
        )
        .route(
            "/api/internal/node-agent/mini-apps/{app_id}/bridge/sessions/{session_id}/ai-sessions/read",
            post(read_bridge_ai_session),
        )
        .route(
            "/api/internal/node-agent/mini-apps/{app_id}/bridge/sessions/{session_id}/ai-sessions/turns/read",
            post(read_bridge_ai_session_turn),
        )
        .route(
            "/api/internal/node-agent/mini-apps/{app_id}/bridge/sessions/{session_id}/ai-sessions/create",
            post(create_bridge_ai_session),
        )
        .route(
            "/api/internal/node-agent/mini-apps/{app_id}/bridge/sessions/{session_id}/scripts/execute",
            post(execute_bridge_script),
        )
        .route(
            "/api/internal/node-agent/mini-apps/{app_id}/bridge/sessions/{session_id}/scripts/runs/read",
            post(read_bridge_script_run),
        )
        .route(
            "/api/internal/node-agent/mini-apps/{app_id}/bridge/sessions/{session_id}/scripts/runs/cancel",
            post(cancel_bridge_script_run),
        )
        .route(
            "/api/internal/node-agent/mini-apps/{app_id}/bridge/sessions/{session_id}",
            delete(close_bridge_session),
        )
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BridgeRequest<T> {
    binding: MiniAppBridgeBinding,
    input: T,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BridgeCloseRequest {
    binding: MiniAppBridgeBinding,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PrepareRevisionRequest {
    revision: u64,
    #[serde(default)]
    frontend_path: Option<String>,
    #[serde(default)]
    frontend_digest: Option<String>,
    #[serde(default)]
    instance_path: Option<String>,
    #[serde(default)]
    instance_digest: Option<String>,
}

fn package_error(error: MiniAppPackageError) -> Response {
    let status = match error.code {
        MiniAppPackageErrorCode::MissingEntry => StatusCode::NOT_FOUND,
        _ => StatusCode::BAD_REQUEST,
    };
    let mut payload = json!({
        "code": error.code.as_str(),
        "message": error.message,
    });
    if let Some(path) = error.path {
        payload["path"] = json!(path);
    }
    (status, Json(json!({ "error": payload }))).into_response()
}

fn invalid_request(message: impl Into<String>) -> Response {
    package_error(MiniAppPackageError {
        code: MiniAppPackageErrorCode::InvalidPackage,
        message: message.into(),
        path: None,
    })
}

fn invalid_bridge_request(message: impl Into<String>) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({
            "error": {
                "code": "invalid_package",
                "message": message.into(),
            }
        })),
    )
        .into_response()
}

fn bridge_error(error: MiniAppBridgeError) -> Response {
    let status = StatusCode::from_u16(error.status_code()).unwrap_or(StatusCode::BAD_REQUEST);
    let mut payload = json!({
        "code": error.code.as_str(),
        "message": error.message,
    });
    if let Some(path) = error.path {
        payload["path"] = json!(path);
    }
    (status, Json(json!({ "error": payload }))).into_response()
}

fn parse_bridge_body<T: DeserializeOwned>(body: serde_json::Value) -> Result<T, Response> {
    serde_json::from_value(body).map_err(|error| invalid_bridge_request(error.to_string()))
}

fn assert_bridge_path(
    app_id: &str,
    session_id: &str,
    binding: &MiniAppBridgeBinding,
) -> Result<(), Response> {
    if binding.app_id != app_id || binding.session_id != session_id {
        return Err(bridge_error(MiniAppBridgeError::new(
            MiniAppBridgeErrorCode::BridgeSessionNotFound,
            "Bridge session was not found.",
        )));
    }
    Ok(())
}

fn optional_package_field(value: Option<String>, field: &str) -> Result<Option<String>, Response> {
    value
        .map(|value| {
            let value = value.trim().to_string();
            if value.is_empty() {
                Err(invalid_request(format!(
                    "{field} must be a non-empty string."
                )))
            } else {
                Ok(value)
            }
        })
        .transpose()
}

fn is_within_root(candidate: &FsPath, root: &FsPath) -> bool {
    candidate.strip_prefix(root).is_ok()
}

fn authorized_package_directory(
    input: &str,
    workspace_roots: &[PathBuf],
) -> Result<PathBuf, MiniAppPackageError> {
    let metadata = fs::symlink_metadata(input).map_err(|_| MiniAppPackageError {
        code: MiniAppPackageErrorCode::InvalidPackage,
        message: "Package source must be an accessible directory.".to_string(),
        path: Some(input.to_string()),
    })?;
    if metadata.file_type().is_symlink() {
        return Err(MiniAppPackageError {
            code: MiniAppPackageErrorCode::Symlink,
            message: "Package source must not be a symbolic link.".to_string(),
            path: Some(input.to_string()),
        });
    }
    if !metadata.is_dir() {
        return Err(MiniAppPackageError {
            code: MiniAppPackageErrorCode::InvalidPackage,
            message: "Package source must be a directory.".to_string(),
            path: Some(input.to_string()),
        });
    }
    let canonical = fs::canonicalize(input).map_err(|error| MiniAppPackageError {
        code: MiniAppPackageErrorCode::InvalidPackage,
        message: format!("Package source is unavailable: {error}"),
        path: Some(input.to_string()),
    })?;
    if workspace_roots
        .iter()
        .filter_map(|root| fs::canonicalize(root).ok())
        .any(|root| is_within_root(&canonical, &root))
    {
        return Ok(canonical);
    }
    Err(MiniAppPackageError {
        code: MiniAppPackageErrorCode::UnsafePath,
        message: "Package source must stay inside an authorized instance workspace.".to_string(),
        path: Some(input.to_string()),
    })
}

async fn prepare_revision(
    State(state): State<AppState>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let input: PrepareRevisionRequest = match serde_json::from_value(body) {
        Ok(input) => input,
        Err(error) => return invalid_request(error.to_string()),
    };
    let frontend_path = match optional_package_field(input.frontend_path, "frontendPath") {
        Ok(value) => value,
        Err(response) => return response,
    };
    let frontend_digest = match optional_package_field(input.frontend_digest, "frontendDigest") {
        Ok(value) => value,
        Err(response) => return response,
    };
    let instance_path = match optional_package_field(input.instance_path, "instancePath") {
        Ok(value) => value,
        Err(response) => return response,
    };
    let instance_digest = match optional_package_field(input.instance_digest, "instanceDigest") {
        Ok(value) => value,
        Err(response) => return response,
    };
    let workspace_roots = {
        let configured = state.repository_service.workspace_roots();
        if configured.is_empty() {
            vec![state.config.workspace_path.clone()]
        } else {
            configured.to_vec()
        }
    };
    let frontend_directory = match frontend_path {
        Some(path) => match authorized_package_directory(&path, &workspace_roots) {
            Ok(path) => Some(path),
            Err(error) => return package_error(error),
        },
        None => None,
    };
    let instance_directory = match instance_path {
        Some(path) => match authorized_package_directory(&path, &workspace_roots) {
            Ok(path) => Some(path),
            Err(error) => return package_error(error),
        },
        None => None,
    };
    let frontend_source = if let Some(directory) = frontend_directory.as_deref() {
        MiniAppPackageSource::Directory(directory)
    } else if let Some(digest) = frontend_digest.as_deref() {
        MiniAppPackageSource::Digest(digest)
    } else {
        return invalid_request("A frontend package directory or digest is required.");
    };
    let instance_source = if let Some(directory) = instance_directory.as_deref() {
        Some(MiniAppPackageSource::Directory(directory))
    } else {
        instance_digest.as_deref().map(MiniAppPackageSource::Digest)
    };
    let result = state
        .mini_apps
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .prepare_revision_from_sources(input.revision, frontend_source, instance_source);
    match result {
        Ok(prepared) => Json(json!({ "data": prepared.app_revision })).into_response(),
        Err(error) => package_error(error),
    }
}

async fn collect_garbage(
    State(state): State<AppState>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let input: MiniAppPackageGcInput = match serde_json::from_value(body) {
        Ok(input) => input,
        Err(error) => return invalid_request(error.to_string()),
    };
    let result = state
        .mini_apps
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .collect_garbage(input);
    match result {
        Ok(result) => Json(json!({ "data": result })).into_response(),
        Err(error) => package_error(error),
    }
}

async fn frontend_delivery(State(state): State<AppState>, Path(digest): Path<String>) -> Response {
    let result = state
        .mini_apps
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .read_frontend_delivery(&digest);
    match result {
        Ok(delivery) => Json(json!({ "data": delivery })).into_response(),
        Err(error) => package_error(error),
    }
}

async fn frontend_file(
    State(state): State<AppState>,
    Path((digest, path)): Path<(String, String)>,
) -> Response {
    let result = state
        .mini_apps
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .read_frontend_file(&digest, &path);
    let file = match result {
        Ok(file) => file,
        Err(error) => return package_error(error),
    };
    let Ok(content_type) = HeaderValue::from_str(&file.content_type) else {
        return package_error(MiniAppPackageError {
            code: MiniAppPackageErrorCode::InvalidPackage,
            message: "Frontend file has an invalid content type.".to_string(),
            path: Some(file.path),
        });
    };
    let content_length = file.bytes.len();
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_LENGTH, content_length)
        .header(header::CACHE_CONTROL, "private, no-store")
        .header("Content-Security-Policy", "sandbox")
        .header("X-Content-Type-Options", "nosniff")
        .header("X-Mini-App-Frontend-Digest", file.reference.digest)
        .body(Body::from(file.bytes))
        .expect("valid mini-app frontend response")
}

fn valid_text(value: &str, max_chars: usize) -> bool {
    !value.trim().is_empty() && value.chars().count() <= max_chars
}

fn valid_artifact_digest(value: &str) -> bool {
    value
        .strip_prefix("sha256:")
        .is_some_and(|hex| hex.len() == 64 && hex.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

fn validate_bridge_binding(binding: &MiniAppBridgeBinding) -> Result<(), Response> {
    if !valid_text(&binding.session_id, 160)
        || !valid_text(&binding.actor_ref, 160)
        || !valid_text(&binding.app_id, 160)
        || !valid_text(&binding.view_id, 160)
        || binding.revision == 0
        || !valid_artifact_digest(&binding.frontend_digest)
        || binding
            .instance_digest
            .as_deref()
            .is_some_and(|digest| !valid_artifact_digest(digest))
        || binding
            .story_id
            .as_deref()
            .is_some_and(|story_id| !valid_text(story_id, 160))
    {
        return Err(invalid_bridge_request("Bridge binding is invalid."));
    }
    Ok(())
}

fn validate_page(page: u64, page_size: u64) -> Result<(), Response> {
    if !(1..=500).contains(&page) || !(1..=100).contains(&page_size) {
        return Err(invalid_bridge_request(
            "page must be between 1 and 500, and pageSize between 1 and 100.",
        ));
    }
    Ok(())
}

async fn start_bridge_session(
    State(state): State<AppState>,
    Path(app_id): Path<String>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let binding: MiniAppBridgeBinding = match parse_bridge_body(body) {
        Ok(binding) => binding,
        Err(response) => return response,
    };
    if binding.app_id != app_id {
        return bridge_error(MiniAppBridgeError::new(
            MiniAppBridgeErrorCode::BridgeSessionNotFound,
            "Bridge session App does not match the requested App.",
        ));
    }
    if let Err(response) = validate_bridge_binding(&binding) {
        return response;
    }
    let result = {
        let mut store = state
            .mini_apps
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.mini_app_bridge.start(&mut store, binding)
    };
    match result {
        Ok(session) => (StatusCode::CREATED, Json(json!({ "data": session }))).into_response(),
        Err(error) => bridge_error(error),
    }
}

async fn read_bridge_file(
    State(state): State<AppState>,
    Path((app_id, session_id)): Path<(String, String)>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let body: BridgeRequest<MiniAppBridgeFileReadInput> = match parse_bridge_body(body) {
        Ok(body) => body,
        Err(response) => return response,
    };
    if let Err(response) = assert_bridge_path(&app_id, &session_id, &body.binding) {
        return response;
    }
    if !valid_text(&body.input.path, 4_096) {
        return invalid_bridge_request("Workspace path is invalid.");
    }
    match state.mini_app_bridge.read_file(&body.binding, &body.input) {
        Ok(result) => Json(json!({ "data": result })).into_response(),
        Err(error) => bridge_error(error),
    }
}

async fn list_bridge_ai_sessions(
    State(state): State<AppState>,
    Path((app_id, session_id)): Path<(String, String)>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let body: BridgeRequest<MiniAppBridgeAiSessionListInput> = match parse_bridge_body(body) {
        Ok(body) => body,
        Err(response) => return response,
    };
    if let Err(response) = assert_bridge_path(&app_id, &session_id, &body.binding) {
        return response;
    }
    if let Err(response) = validate_page(body.input.page, body.input.page_size) {
        return response;
    }
    match state
        .mini_app_bridge
        .list_ai_sessions(&body.binding, &body.input)
    {
        Ok(result) => Json(json!({ "data": result })).into_response(),
        Err(error) => bridge_error(error),
    }
}

async fn read_bridge_ai_session(
    State(state): State<AppState>,
    Path((app_id, session_id)): Path<(String, String)>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let body: BridgeRequest<MiniAppBridgeAiSessionReadInput> = match parse_bridge_body(body) {
        Ok(body) => body,
        Err(response) => return response,
    };
    if let Err(response) = assert_bridge_path(&app_id, &session_id, &body.binding) {
        return response;
    }
    if !valid_text(&body.input.session_id, 120) {
        return invalid_bridge_request("AI Session ID is invalid.");
    }
    match state
        .mini_app_bridge
        .read_ai_session(&body.binding, &body.input)
    {
        Ok(result) => Json(json!({ "data": result })).into_response(),
        Err(error) => bridge_error(error),
    }
}

async fn read_bridge_ai_session_turn(
    State(state): State<AppState>,
    Path((app_id, session_id)): Path<(String, String)>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let body: BridgeRequest<MiniAppBridgeAiSessionTurnReadInput> = match parse_bridge_body(body) {
        Ok(body) => body,
        Err(response) => return response,
    };
    if let Err(response) = assert_bridge_path(&app_id, &session_id, &body.binding) {
        return response;
    }
    if !valid_text(&body.input.session_id, 120) || !valid_text(&body.input.turn_id, 240) {
        return invalid_bridge_request("AI Session turn is invalid.");
    }
    if let Err(response) = validate_page(body.input.page, body.input.page_size) {
        return response;
    }
    if !(256..=32_000).contains(&body.input.max_text_chars) {
        return invalid_bridge_request("maxTextChars must be between 256 and 32000.");
    }
    match state
        .mini_app_bridge
        .read_ai_session_turn(&body.binding, &body.input)
        .await
    {
        Ok(result) => Json(json!({ "data": result })).into_response(),
        Err(error) => bridge_error(error),
    }
}

async fn create_bridge_ai_session(
    State(state): State<AppState>,
    Path((app_id, session_id)): Path<(String, String)>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let body: BridgeRequest<MiniAppBridgeAiSessionCreateInput> = match parse_bridge_body(body) {
        Ok(body) => body,
        Err(response) => return response,
    };
    if let Err(response) = assert_bridge_path(&app_id, &session_id, &body.binding) {
        return response;
    }
    let input = body.input;
    if !valid_text(&input.client_request_id, 160)
        || input.message.trim().is_empty()
        || input.message.chars().count() > 20_000
        || !valid_text(&input.agent, 80)
        || input.model_selection.as_ref().is_some_and(|selection| {
            !valid_text(&selection.model_entity_id, 120)
                || !valid_text(&selection.model_name, 240)
                || selection
                    .model_upstream_name
                    .as_deref()
                    .is_some_and(|name| !valid_text(name, 240))
        })
    {
        return invalid_bridge_request("AI Session create input is invalid.");
    }
    match state
        .mini_app_bridge
        .create_ai_session(&body.binding, input)
        .await
    {
        Ok(result) => Json(json!({ "data": result })).into_response(),
        Err(error) => bridge_error(error),
    }
}

async fn execute_bridge_script(
    State(state): State<AppState>,
    Path((app_id, session_id)): Path<(String, String)>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let body: BridgeRequest<MiniAppBridgeScriptExecuteInput> = match parse_bridge_body(body) {
        Ok(body) => body,
        Err(response) => return response,
    };
    if let Err(response) = assert_bridge_path(&app_id, &session_id, &body.binding) {
        return response;
    }
    if !valid_text(&body.input.client_request_id, 160) || !valid_text(&body.input.script_id, 80) {
        return invalid_bridge_request("Script execution input is invalid.");
    }
    let mut store = state
        .mini_apps
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    match state
        .mini_app_bridge
        .execute_script(&mut store, &body.binding, body.input)
    {
        Ok(result) => Json(json!({ "data": result })).into_response(),
        Err(error) => bridge_error(error),
    }
}

async fn read_bridge_script_run(
    State(state): State<AppState>,
    Path((app_id, session_id)): Path<(String, String)>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let body: BridgeRequest<MiniAppBridgeScriptRunInput> = match parse_bridge_body(body) {
        Ok(body) => body,
        Err(response) => return response,
    };
    if let Err(response) = assert_bridge_path(&app_id, &session_id, &body.binding) {
        return response;
    }
    if !valid_text(&body.input.run_id, 160) {
        return invalid_bridge_request("Script run ID is invalid.");
    }
    match state
        .mini_app_bridge
        .read_script_run(&body.binding, &body.input)
    {
        Ok(result) => Json(json!({ "data": result })).into_response(),
        Err(error) => bridge_error(error),
    }
}

async fn cancel_bridge_script_run(
    State(state): State<AppState>,
    Path((app_id, session_id)): Path<(String, String)>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let body: BridgeRequest<MiniAppBridgeScriptRunInput> = match parse_bridge_body(body) {
        Ok(body) => body,
        Err(response) => return response,
    };
    if let Err(response) = assert_bridge_path(&app_id, &session_id, &body.binding) {
        return response;
    }
    if !valid_text(&body.input.run_id, 160) {
        return invalid_bridge_request("Script run ID is invalid.");
    }
    match state
        .mini_app_bridge
        .cancel_script_run(&body.binding, &body.input)
        .await
    {
        Ok(result) => Json(json!({ "data": result })).into_response(),
        Err(error) => bridge_error(error),
    }
}

async fn close_bridge_session(
    State(state): State<AppState>,
    Path((app_id, session_id)): Path<(String, String)>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let body: BridgeCloseRequest = match parse_bridge_body(body) {
        Ok(body) => body,
        Err(response) => return response,
    };
    if let Err(response) = assert_bridge_path(&app_id, &session_id, &body.binding) {
        return response;
    }
    match state.mini_app_bridge.close(&body.binding) {
        Ok(closed) => Json(json!({ "data": { "closed": closed } })).into_response(),
        Err(error) => bridge_error(error),
    }
}

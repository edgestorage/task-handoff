use std::fs;
use std::path::PathBuf;

use axum::{
    body::Body,
    extract::{Path, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::json;
use tokio::io::AsyncWriteExt;

use crate::{
    state::AppState,
    th_mini_app_bridge::ThMiniAppBridgeError,
    th_mini_apps::{
        restrict_path,
        ThMiniAppAgentTool, ThMiniAppPackageError, ThMiniAppPackageErrorCode,
        ThMiniAppPackageGcInput,
    },
};
use controlled_instance_protocol::{
    ThMiniAppBridgeBinding, ThMiniAppBridgeCancelInput, ThMiniAppBridgeErrorCode,
    ThMiniAppBridgeInvokeInput, ThMiniAppErrorCode, ThMiniAppInvokeOptions, ThMiniAppMethodEffect,
    TH_MINI_APP_MAX_PACKAGE_BYTES, TH_MINI_APP_STORE_DIGEST_HEADER,
    TH_MINI_APP_STORE_INGEST_PATH, TH_MINI_APP_STORE_SIZE_HEADER,
};
use controlled_instance_workspace::{
    file_access_scope_mode, instance_workspace_root, resolve_runtime_path,
};

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/internal/node-agent/th-mini-apps/prepare",
            post(prepare_revision),
        )
        .route(
            "/api/internal/node-agent/th-mini-apps/gc",
            post(collect_garbage),
        )
        .route(TH_MINI_APP_STORE_INGEST_PATH, post(ingest_store_archive))
        .route("/api/internal/node-agent/th-mini-apps/project", post(managed_project))
        .route(
            "/api/internal/node-agent/th-mini-apps/agent/invoke",
            post(invoke_agent_backend),
        )
        .route(
            "/api/internal/node-agent/th-mini-apps/agent/cancel",
            post(cancel_agent_backend),
        )
        .route(
            "/api/internal/node-agent/th-mini-apps/manifests/{manifest_digest}/frontends/{digest}",
            get(frontend_delivery),
        )
        .route(
            "/api/internal/node-agent/th-mini-apps/manifests/{manifest_digest}/frontends/{digest}/files/{*path}",
            get(frontend_file),
        )
        .route(
            "/api/internal/node-agent/th-mini-apps/{app_id}/bridge/sessions",
            post(start_bridge_session),
        )
        .route(
            "/api/internal/node-agent/th-mini-apps/{app_id}/bridge/sessions/{session_id}/backend/invoke",
            post(invoke_bridge_backend),
        )
        .route(
            "/api/internal/node-agent/th-mini-apps/{app_id}/bridge/sessions/{session_id}/backend/debug-invoke",
            post(debug_invoke_bridge_backend),
        )
        .route(
            "/api/internal/node-agent/th-mini-apps/{app_id}/bridge/sessions/{session_id}/backend/cancel",
            post(cancel_bridge_backend),
        )
        .route(
            "/api/internal/node-agent/th-mini-apps/{app_id}/bridge/sessions/{session_id}/backend/catalog",
            post(read_bridge_catalog),
        )
        .route(
            "/api/internal/node-agent/th-mini-apps/{app_id}/bridge/sessions/{session_id}",
            delete(close_bridge_session),
        )
}

fn feature_disabled_response() -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(json!({
            "error": {
                "code": "feature_disabled",
                "message": "TH Mini Apps are disabled for this TaskHandoff deployment."
            }
        })),
    )
        .into_response()
}

fn require_enabled(state: &AppState) -> Option<Response> {
    (!state.th_mini_app_bridge.enabled()).then(feature_disabled_response)
}

fn require_debug_enabled(state: &AppState) -> Option<Response> {
    (!state.th_mini_app_bridge.debug_enabled()).then(|| {
        (
            StatusCode::FORBIDDEN,
            Json(json!({
                "error": {
                    "code": "th_mini_app_debug_disabled",
                    "message": "TH Mini App debugging is disabled for this controlled instance."
                }
            })),
        )
            .into_response()
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BridgeRequest<T> {
    binding: ThMiniAppBridgeBinding,
    input: T,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BridgeBindingRequest {
    binding: ThMiniAppBridgeBinding,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PrepareRevisionRequest {
    revision: u64,
    project_path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AgentInvokeRequest {
    app_id: String,
    app_revision: u64,
    manifest_digest: String,
    frontend_digest: String,
    #[serde(default)]
    backend_digest: Option<String>,
    tool: String,
    mode: String,
    arguments: serde_json::Value,
    #[serde(default)]
    session_id: Option<String>,
    #[serde(default)]
    story_id: Option<String>,
    request_id: String,
    #[serde(default)]
    timeout_ms: Option<u64>,
    #[serde(default)]
    client_request_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AgentCancelRequest {
    request_id: String,
}

fn agent_tool_success(value: serde_json::Value) -> serde_json::Value {
    json!({
        "content": [{ "type": "text", "text": serde_json::to_string(&value).unwrap_or_else(|_| "null".to_string()) }],
        "structuredContent": value,
        "isError": false
    })
}

fn agent_tool_error(
    code: &str,
    message: impl Into<String>,
    app_id: &str,
    app_revision: u64,
    tool: &str,
    retryable: bool,
) -> serde_json::Value {
    let error = json!({
        "code": code,
        "message": message.into(),
        "retryable": retryable,
        "appId": app_id,
        "appRevision": app_revision,
        "tool": tool
    });
    let text = serde_json::to_string(&json!({ "error": error.clone() }))
        .unwrap_or_else(|_| "{}".to_string());
    json!({
        "content": [{ "type": "text", "text": text }],
        "structuredContent": { "error": error },
        "isError": true
    })
}

fn agent_error_code(error: ThMiniAppErrorCode) -> &'static str {
    match error {
        ThMiniAppErrorCode::Timeout => "AGENT_TOOL_TIMEOUT",
        ThMiniAppErrorCode::Cancelled => "AGENT_TOOL_CANCELLED",
        ThMiniAppErrorCode::InputInvalid => "AGENT_TOOL_INPUT_INVALID",
        ThMiniAppErrorCode::OutputInvalid | ThMiniAppErrorCode::LimitExceeded => {
            "AGENT_TOOL_OUTPUT_INVALID"
        }
        ThMiniAppErrorCode::CapabilityDenied => "AGENT_TOOL_APPROVAL_DENIED",
        ThMiniAppErrorCode::CapabilityUnavailable => "AGENT_TOOL_UNAVAILABLE",
        ThMiniAppErrorCode::MethodNotFound => "AGENT_TOOL_NOT_FOUND",
        _ => "AGENT_TOOL_EXECUTION_FAILED",
    }
}

fn package_error(error: ThMiniAppPackageError) -> Response {
    let mut payload = json!({
        "code": error.code.as_str(),
        "message": error.message,
    });
    if let Some(path) = error.path {
        payload["path"] = json!(path);
    }
    let status = if error.code == ThMiniAppPackageErrorCode::PackageTooLarge {
        StatusCode::PAYLOAD_TOO_LARGE
    } else {
        StatusCode::BAD_REQUEST
    };
    (status, Json(json!({ "error": payload }))).into_response()
}

fn invalid_request(message: impl Into<String>) -> Response {
    package_error(ThMiniAppPackageError {
        code: ThMiniAppPackageErrorCode::InvalidPackage,
        message: message.into(),
        path: None,
    })
}

fn invalid_package(message: impl Into<String>) -> ThMiniAppPackageError {
    ThMiniAppPackageError {
        code: ThMiniAppPackageErrorCode::InvalidPackage,
        message: message.into(),
        path: None,
    }
}

fn store_header<'a>(headers: &'a HeaderMap, name: &str) -> Result<&'a str, ThMiniAppPackageError> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| invalid_package(format!("{name} header is required.")))
}

fn valid_store_digest(value: &str) -> bool {
    let Some(hex) = value.strip_prefix("sha256:") else {
        return false;
    };
    hex.len() == 64
        && hex
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

async fn write_store_archive(
    body: Body,
    archive_path: &std::path::Path,
    declared_size_bytes: u64,
) -> Result<(), ThMiniAppPackageError> {
    let mut output = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(archive_path)
        .await
        .map_err(|error| invalid_package(error.to_string()))?;
    let mut stream = body.into_data_stream();
    let mut total_bytes = 0_u64;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| invalid_package(error.to_string()))?;
        total_bytes = total_bytes.saturating_add(chunk.len() as u64);
        if total_bytes > TH_MINI_APP_MAX_PACKAGE_BYTES {
            return Err(ThMiniAppPackageError {
                code: ThMiniAppPackageErrorCode::PackageTooLarge,
                message: format!(
                    "Package archive exceeds {TH_MINI_APP_MAX_PACKAGE_BYTES} bytes."
                ),
                path: None,
            });
        }
        if total_bytes > declared_size_bytes {
            return Err(invalid_package(format!(
                "Package archive exceeds the declared {declared_size_bytes} bytes."
            )));
        }
        output
            .write_all(&chunk)
            .await
            .map_err(|error| invalid_package(error.to_string()))?;
    }
    output
        .flush()
        .await
        .map_err(|error| invalid_package(error.to_string()))?;
    drop(output);
    if total_bytes != declared_size_bytes {
        return Err(invalid_package(format!(
            "Package archive contained {total_bytes} bytes but declared {declared_size_bytes} bytes."
        )));
    }
    restrict_path(archive_path, 0o600)?;
    Ok(())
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

fn bridge_error(error: ThMiniAppBridgeError) -> Response {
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

fn parse_bridge_body<T>(body: serde_json::Value) -> Result<T, Response>
where
    T: serde::de::DeserializeOwned,
{
    serde_json::from_value(body).map_err(|error| invalid_bridge_request(error.to_string()))
}

fn assert_bridge_path(
    app_id: &str,
    session_id: &str,
    binding: &ThMiniAppBridgeBinding,
) -> Result<(), Response> {
    if binding.app_id != app_id || binding.session_id != session_id {
        return Err(bridge_error(ThMiniAppBridgeError::new(
            ThMiniAppBridgeErrorCode::BridgeSessionNotFound,
            "Bridge session identity does not match the requested route.",
        )));
    }
    Ok(())
}

fn authorized_package_directory(input: &str) -> Result<PathBuf, ThMiniAppPackageError> {
    let resolved = resolve_runtime_path(
        input,
        &instance_workspace_root(),
        true,
        file_access_scope_mode(),
    )
    .map_err(|error| ThMiniAppPackageError {
        code: if error.code == "RUNTIME_PATH_SCOPE_DENIED" {
            ThMiniAppPackageErrorCode::UnsafePath
        } else {
            ThMiniAppPackageErrorCode::InvalidPackage
        },
        message: error.message,
        path: Some(input.to_string()),
    })?;
    let metadata = fs::symlink_metadata(&resolved).map_err(|_| ThMiniAppPackageError {
        code: ThMiniAppPackageErrorCode::InvalidPackage,
        message: "Package source must be an accessible directory.".to_string(),
        path: Some(input.to_string()),
    })?;
    if metadata.file_type().is_symlink() {
        return Err(ThMiniAppPackageError {
            code: ThMiniAppPackageErrorCode::Symlink,
            message: "Package source must not be a symbolic link.".to_string(),
            path: Some(input.to_string()),
        });
    }
    if !metadata.is_dir() {
        return Err(ThMiniAppPackageError {
            code: ThMiniAppPackageErrorCode::InvalidPackage,
            message: "Package source must be a directory.".to_string(),
            path: Some(input.to_string()),
        });
    }
    Ok(resolved)
}

async fn invoke_agent_backend(
    State(state): State<AppState>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    if let Some(response) = require_enabled(&state) {
        return response;
    }
    let input: AgentInvokeRequest = match serde_json::from_value(body) {
        Ok(input) => input,
        Err(error) => return invalid_request(format!("Invalid agent invocation request: {error}")),
    };
    let (manifest, backend) = {
        let mut store = state
            .th_mini_apps
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let (manifest, _) = match store.read_manifest(&input.manifest_digest) {
            Ok(value) => value,
            Err(error) => return package_error(error),
        };
        if let Err(error) =
            store.read_frontend_delivery(&input.manifest_digest, &input.frontend_digest)
        {
            return package_error(error);
        }
        if manifest.backend.is_some() != input.backend_digest.is_some() {
            return Json(json!({ "data": agent_tool_error(
                "AGENT_TOOL_EXECUTION_FAILED",
                "The backend package does not match the agent tool declaration.",
                &input.app_id,
                input.app_revision,
                &input.tool,
                false,
            ) }))
            .into_response();
        }
        let backend = match input.backend_digest.as_deref() {
            Some(digest) => match store.read_backend_package(&input.manifest_digest, digest) {
                Ok(backend) => Some(backend),
                Err(error) => return package_error(error),
            },
            None => None,
        };
        (manifest, backend)
    };
    let Some(agent) = manifest.agent.as_ref() else {
        return Json(json!({ "data": agent_tool_error(
            "AGENT_TOOL_NOT_FOUND",
            format!("TH Mini App tool {} is not declared.", input.tool),
            &input.app_id,
            input.app_revision,
            &input.tool,
            false,
        ) }))
        .into_response();
    };
    let Some(tool) = agent.tools.iter().find(|tool| tool.name() == input.tool) else {
        return Json(json!({ "data": agent_tool_error(
            "AGENT_TOOL_NOT_FOUND",
            format!("TH Mini App tool {} is not declared.", input.tool),
            &input.app_id,
            input.app_revision,
            &input.tool,
            false,
        ) }))
        .into_response();
    };
    if matches!(tool, ThMiniAppAgentTool::Frontend { .. }) {
        return Json(json!({ "data": agent_tool_error(
            "AGENT_TOOL_UNAVAILABLE",
            "This TH Mini App tool executes in the frontend Widget.",
            &input.app_id,
            input.app_revision,
            &input.tool,
            false,
        ) }))
        .into_response();
    }
    let Some(method) = manifest
        .backend
        .as_ref()
        .and_then(|backend| {
            backend
                .methods
                .iter()
                .find(|method| method.id == input.tool)
        })
        .cloned()
    else {
        return Json(json!({ "data": agent_tool_error(
            "AGENT_TOOL_NOT_FOUND",
            format!("TH Mini App backend method {} is not declared.", input.tool),
            &input.app_id,
            input.app_revision,
            &input.tool,
            false,
        ) }))
        .into_response();
    };
    let read_only = method.effect == ThMiniAppMethodEffect::Read;
    if (input.mode == "read") != read_only {
        return Json(json!({ "data": agent_tool_error(
            "AGENT_TOOL_READ_ONLY_MISMATCH",
            if input.mode == "read" { "This tool is not read-only." } else { "This tool is read-only; use the read path." },
            &input.app_id,
            input.app_revision,
            &input.tool,
            false,
        ) }))
        .into_response();
    }
    let Some(backend) = backend else {
        return Json(json!({ "data": agent_tool_error(
            "AGENT_TOOL_UNAVAILABLE",
            "This TH Mini App has no backend package.",
            &input.app_id,
            input.app_revision,
            &input.tool,
            false,
        ) }))
        .into_response();
    };
    let binding = ThMiniAppBridgeBinding {
        session_id: format!("agent-{}", input.request_id),
        actor_ref: format!("agent-{}", input.session_id.as_deref().unwrap_or("unknown")),
        app_id: input.app_id.clone(),
        view_id: format!("agent-view-{}", input.request_id),
        revision: input.app_revision,
        manifest_digest: input.manifest_digest.clone(),
        frontend_digest: input.frontend_digest.clone(),
        backend_digest: input.backend_digest.clone(),
        story_id: input.story_id.clone(),
    };
    let outcome = state
        .th_mini_app_bridge
        .invoke_agent_backend(
            backend,
            binding,
            method,
            ThMiniAppBridgeInvokeInput {
                request_id: input.request_id.clone(),
                method: input.tool.clone(),
                input: input.arguments.clone(),
                options: Some(ThMiniAppInvokeOptions {
                    client_request_id: input.client_request_id.clone(),
                    timeout_ms: input.timeout_ms,
                }),
            },
        )
        .await;
    match outcome {
        Ok(value) => Json(json!({ "data": agent_tool_success(value) })).into_response(),
        Err(error) => Json(json!({ "data": agent_tool_error(
            agent_error_code(error.code),
            &error.message,
            &input.app_id,
            input.app_revision,
            &input.tool,
            error.retryable,
        ) }))
        .into_response(),
    }
}

async fn cancel_agent_backend(
    State(state): State<AppState>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    if let Some(response) = require_enabled(&state) {
        return response;
    }
    let input: AgentCancelRequest = match serde_json::from_value(body) {
        Ok(input) => input,
        Err(error) => {
            return invalid_request(format!("Invalid agent cancellation request: {error}"))
        }
    };
    if input.request_id.trim().is_empty() {
        return invalid_request("requestId is required.");
    }
    let cancelled = state
        .th_mini_app_bridge
        .cancel_agent(input.request_id.trim());
    Json(json!({ "data": { "cancelled": cancelled } })).into_response()
}

async fn prepare_revision(
    State(state): State<AppState>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    if let Some(response) = require_enabled(&state) {
        return response;
    }
    let input: PrepareRevisionRequest = match serde_json::from_value(body) {
        Ok(input) => input,
        Err(error) => return invalid_request(error.to_string()),
    };
    if input.revision == 0 {
        return invalid_request("revision must be a positive integer.");
    }
    let project_path = input.project_path.trim().to_string();
    if project_path.is_empty() || project_path.len() > 4_096 {
        return invalid_request(
            "projectPath must be a non-empty string no longer than 4096 characters.",
        );
    }
    let project_directory = match authorized_package_directory(&project_path) {
        Ok(path) => path,
        Err(error) => return package_error(error),
    };
    let result = state
        .th_mini_apps
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .prepare_revision(input.revision, project_directory);
    match result {
        Ok(prepared) => Json(json!({
            "data": {
                "appRevision": prepared.app_revision,
                "projectDigest": prepared.project_digest,
                "manifest": prepared.manifest,
            }
        }))
        .into_response(),
        Err(error) => package_error(error),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectRequest {
    project_digest: String,
    workspace: Option<String>,
}

async fn managed_project(State(state): State<AppState>, Json(input): Json<ProjectRequest>) -> Response {
    if let Some(response) = require_enabled(&state) {
        return response;
    }
    let store = state.th_mini_apps.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let result = match input.workspace {
        Some(workspace) => authorized_package_directory(&workspace)
            .and_then(|path| store.checkout_project(&input.project_digest, &path))
            .map(|path| json!({"projectPath": path})),
        None => store.verify_project(&input.project_digest).map(|_| json!({"verified": true})),
    };
    match result {
        Ok(data) => Json(json!({"data": data})).into_response(),
        Err(error) => package_error(error),
    }
}

async fn collect_garbage(
    State(state): State<AppState>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    if let Some(response) = require_enabled(&state) {
        return response;
    }
    let input: ThMiniAppPackageGcInput = match serde_json::from_value(body) {
        Ok(input) => input,
        Err(error) => return invalid_request(error.to_string()),
    };
    let result = state
        .th_mini_apps
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .collect_garbage(input);
    match result {
        Ok(result) => Json(json!({ "data": result })).into_response(),
        Err(error) => package_error(error),
    }
}

async fn ingest_store_archive(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    if let Some(response) = require_enabled(&state) {
        return response;
    }
    let digest = match store_header(&headers, TH_MINI_APP_STORE_DIGEST_HEADER) {
        Ok(value) if valid_store_digest(value) => value.to_string(),
        Ok(_) => {
            return package_error(invalid_package(
                "Package archive digest must be sha256:<64 lowercase hex characters>.",
            ))
        }
        Err(error) => return package_error(error),
    };
    let size_bytes = match store_header(&headers, TH_MINI_APP_STORE_SIZE_HEADER) {
        Ok(value) => {
            if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
                return package_error(invalid_package(
                    "Package archive size must be a positive integer.",
                ));
            }
            match value.parse::<u64>() {
                Ok(size) if size > 0 && size <= TH_MINI_APP_MAX_PACKAGE_BYTES => size,
                _ => {
                    return package_error(invalid_package(
                        "Package archive size must be a positive integer within the supported limit.",
                    ))
                }
            }
        }
        Err(error) => return package_error(error),
    };
    let staging = {
        let mut store = state
            .th_mini_apps
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match store.begin_store_ingest(&digest, size_bytes) {
            Ok(staging) => staging,
            Err(error) => return package_error(error),
        }
    };
    if let Err(error) = write_store_archive(body, staging.archive_path(), size_bytes).await {
        return package_error(error);
    }
    let result = state
        .th_mini_apps
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .ingest_staged_archive(staging, &digest, size_bytes);
    match result {
        Ok(result) => Json(json!({ "data": result })).into_response(),
        Err(error) => package_error(error),
    }
}

async fn frontend_delivery(
    State(state): State<AppState>,
    Path((manifest_digest, digest)): Path<(String, String)>,
) -> Response {
    if let Some(response) = require_enabled(&state) {
        return response;
    }
    let result = state
        .th_mini_apps
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .read_frontend_delivery(&manifest_digest, &digest);
    match result {
        Ok(delivery) => Json(json!({ "data": delivery })).into_response(),
        Err(error) => package_error(error),
    }
}

async fn frontend_file(
    State(state): State<AppState>,
    Path((manifest_digest, digest, path)): Path<(String, String, String)>,
) -> Response {
    if let Some(response) = require_enabled(&state) {
        return response;
    }
    let result = state
        .th_mini_apps
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .read_frontend_file(&manifest_digest, &digest, &path);
    let file = match result {
        Ok(file) => file,
        Err(error) => return package_error(error),
    };
    let Ok(content_type) = HeaderValue::from_str(&file.content_type) else {
        return invalid_request("The frontend content type is invalid.");
    };
    let Some(cache_control) = HeaderValue::from_str("private, no-store").ok() else {
        return invalid_request("The frontend cache policy is invalid.");
    };
    let Some(content_security_policy) = HeaderValue::from_str("sandbox").ok() else {
        return invalid_request("The frontend content security policy is invalid.");
    };
    let Some(nosniff) = HeaderValue::from_str("nosniff").ok() else {
        return invalid_request("The frontend content type policy is invalid.");
    };
    let Ok(digest_header) = HeaderValue::from_str(&file.reference.digest) else {
        return invalid_request("The frontend digest is invalid.");
    };
    let Ok(manifest_header) = HeaderValue::from_str(&manifest_digest) else {
        return invalid_request("The frontend manifest digest is invalid.");
    };
    let mut response = Body::from(file.bytes).into_response();
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, content_type);
    headers.insert(header::CACHE_CONTROL, cache_control);
    headers.insert(header::CONTENT_SECURITY_POLICY, content_security_policy);
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, nosniff);
    headers.insert("x-th-mini-app-manifest-digest", manifest_header);
    headers.insert("x-th-mini-app-frontend-digest", digest_header);
    response
}

async fn start_bridge_session(
    State(state): State<AppState>,
    Path(app_id): Path<String>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    if let Some(response) = require_enabled(&state) {
        return response;
    }
    let binding: ThMiniAppBridgeBinding = match parse_bridge_body(body) {
        Ok(binding) => binding,
        Err(response) => return response,
    };
    if binding.app_id != app_id {
        return bridge_error(ThMiniAppBridgeError::new(
            ThMiniAppBridgeErrorCode::BridgeSessionNotFound,
            "Bridge session App does not match the requested App.",
        ));
    }
    let result = {
        let mut store = state
            .th_mini_apps
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.th_mini_app_bridge.start(&mut store, binding)
    };
    match result {
        Ok(session) => (StatusCode::CREATED, Json(json!({ "data": session }))).into_response(),
        Err(error) => bridge_error(error),
    }
}

async fn invoke_bridge_backend(
    State(state): State<AppState>,
    Path((app_id, session_id)): Path<(String, String)>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    if let Some(response) = require_enabled(&state) {
        return response;
    }
    let body: BridgeRequest<ThMiniAppBridgeInvokeInput> = match parse_bridge_body(body) {
        Ok(body) => body,
        Err(response) => return response,
    };
    if let Err(response) = assert_bridge_path(&app_id, &session_id, &body.binding) {
        return response;
    }
    match state
        .th_mini_app_bridge
        .invoke(&body.binding, body.input)
        .await
    {
        Ok(result) => Json(json!({ "data": result })).into_response(),
        Err(error) => bridge_error(error),
    }
}

async fn debug_invoke_bridge_backend(
    State(state): State<AppState>,
    Path((app_id, session_id)): Path<(String, String)>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    if let Some(response) = require_enabled(&state) {
        return response;
    }
    if let Some(response) = require_debug_enabled(&state) {
        return response;
    }
    let body: BridgeRequest<ThMiniAppBridgeInvokeInput> = match parse_bridge_body(body) {
        Ok(body) => body,
        Err(response) => return response,
    };
    if let Err(response) = assert_bridge_path(&app_id, &session_id, &body.binding) {
        return response;
    }
    match state
        .th_mini_app_bridge
        .invoke_debug(&body.binding, body.input)
        .await
    {
        Ok(result) => Json(json!({ "data": result })).into_response(),
        Err(error) => bridge_error(error),
    }
}

async fn cancel_bridge_backend(
    State(state): State<AppState>,
    Path((app_id, session_id)): Path<(String, String)>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    if let Some(response) = require_enabled(&state) {
        return response;
    }
    let body: BridgeRequest<ThMiniAppBridgeCancelInput> = match parse_bridge_body(body) {
        Ok(body) => body,
        Err(response) => return response,
    };
    if let Err(response) = assert_bridge_path(&app_id, &session_id, &body.binding) {
        return response;
    }
    match state.th_mini_app_bridge.cancel(&body.binding, &body.input) {
        Ok(result) => Json(json!({ "data": result })).into_response(),
        Err(error) => bridge_error(error),
    }
}

async fn read_bridge_catalog(
    State(state): State<AppState>,
    Path((app_id, session_id)): Path<(String, String)>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    if let Some(response) = require_enabled(&state) {
        return response;
    }
    let body: BridgeBindingRequest = match parse_bridge_body(body) {
        Ok(body) => body,
        Err(response) => return response,
    };
    if let Err(response) = assert_bridge_path(&app_id, &session_id, &body.binding) {
        return response;
    }
    match state.th_mini_app_bridge.catalog(&body.binding) {
        Ok(result) => Json(json!({ "data": result })).into_response(),
        Err(error) => bridge_error(error),
    }
}

async fn close_bridge_session(
    State(state): State<AppState>,
    Path((app_id, session_id)): Path<(String, String)>,
    body: Option<Json<serde_json::Value>>,
) -> Response {
    if let Some(response) = require_enabled(&state) {
        return response;
    }
    let body = body.map(|Json(value)| value).unwrap_or_else(|| json!({}));
    let body: BridgeBindingRequest = match parse_bridge_body(body) {
        Ok(body) => body,
        Err(response) => return response,
    };
    if let Err(response) = assert_bridge_path(&app_id, &session_id, &body.binding) {
        return response;
    }
    match state.th_mini_app_bridge.close(&body.binding) {
        Ok(closed) => Json(json!({ "data": { "closed": closed } })).into_response(),
        Err(error) => bridge_error(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_error_codes_match_the_shared_mcp_result_contract() {
        assert_eq!(
            agent_error_code(ThMiniAppErrorCode::Timeout),
            "AGENT_TOOL_TIMEOUT"
        );
        assert_eq!(
            agent_error_code(ThMiniAppErrorCode::Cancelled),
            "AGENT_TOOL_CANCELLED"
        );
        assert_eq!(
            agent_error_code(ThMiniAppErrorCode::InputInvalid),
            "AGENT_TOOL_INPUT_INVALID"
        );
        assert_eq!(
            agent_error_code(ThMiniAppErrorCode::OutputInvalid),
            "AGENT_TOOL_OUTPUT_INVALID"
        );
        assert_eq!(
            agent_error_code(ThMiniAppErrorCode::LimitExceeded),
            "AGENT_TOOL_OUTPUT_INVALID"
        );
        assert_eq!(
            agent_error_code(ThMiniAppErrorCode::CapabilityDenied),
            "AGENT_TOOL_APPROVAL_DENIED"
        );
        assert_eq!(
            agent_error_code(ThMiniAppErrorCode::CapabilityUnavailable),
            "AGENT_TOOL_UNAVAILABLE"
        );
        assert_eq!(
            agent_error_code(ThMiniAppErrorCode::MethodNotFound),
            "AGENT_TOOL_NOT_FOUND"
        );
        assert_eq!(
            agent_error_code(ThMiniAppErrorCode::ProviderFailed),
            "AGENT_TOOL_EXECUTION_FAILED"
        );
    }
}

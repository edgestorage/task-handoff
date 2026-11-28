use crate::{
    server::{api_error, bearer_token, tokens_match},
    state::AppState,
    thctl_instance_connections::ThctlConnectionError,
};
use axum::{
    body::{to_bytes, Body, Bytes},
    extract::{
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
    Json, Router,
};
use controlled_instance_protocol::{
    thctl_instance_control::{
        is_thctl_instance_stream_data_frame, ThctlInstanceBrokerHttpRequest,
        ThctlInstanceChannelFrame, ThctlInstanceControlMessage, THCTL_INSTANCE_BROKER_HTTP_PATH,
        THCTL_INSTANCE_BROKER_WEBSOCKET_PATH, THCTL_INSTANCE_CLI_WEBSOCKET_PATH,
        THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES, THCTL_INSTANCE_WEBSOCKET_ATTACHED,
    },
    ApiEnvelope, ThctlInstanceConnectionConnectAuthorize, ThctlInstanceConnectionDecision,
    ThctlInstanceConnectionDefault, ThctlInstanceConnectionRevoke,
    THCTL_INSTANCE_CONNECTIONS_CONNECT_PATH, THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER,
    THCTL_INSTANCE_CONNECTIONS_DEFAULT_PATH, THCTL_INSTANCE_CONNECTIONS_PATH,
    THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION, THCTL_INSTANCE_CONNECTIONS_USER_HEADER,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use tokio::sync::{broadcast, mpsc, watch};

const HELLO_TIMEOUT: Duration = Duration::from_secs(10);
const ATTACH_TIMEOUT: Duration = Duration::from_secs(15);
const ATTACH_MAX_PENDING_FRAMES: usize = 256;
const ATTACH_MAX_PENDING_BYTES: usize = 4 * 1024 * 1024;
const DECISION_BODY_LIMIT: usize = 16 * 1024;
const BROKER_BODY_LIMIT: usize = 32 * 1024 * 1024;
const OUTBOUND_CAPACITY: usize = 64;
const FORWARDED_RESPONSE_HEADERS: &[&str] = &[
    "connection",
    "content-length",
    "keep-alive",
    "transfer-encoding",
    "upgrade",
];

#[derive(Debug, Clone)]
struct ProxyContext {
    control_plane_id: String,
    #[allow(dead_code)]
    user_id: String,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(THCTL_INSTANCE_CONNECTIONS_PATH, get(snapshot))
        .route(
            &format!("{THCTL_INSTANCE_CONNECTIONS_PATH}/requests/{{request_ref}}/decision"),
            post(decide),
        )
        .route(
            &format!("{THCTL_INSTANCE_CONNECTIONS_PATH}/connections/{{control_plane_id}}"),
            delete(revoke),
        )
        .route(THCTL_INSTANCE_CONNECTIONS_DEFAULT_PATH, put(set_default))
        .route(THCTL_INSTANCE_CONNECTIONS_CONNECT_PATH, put(connect))
        .route(THCTL_INSTANCE_BROKER_HTTP_PATH, post(broker_http))
        .route(THCTL_INSTANCE_BROKER_WEBSOCKET_PATH, get(broker_websocket))
        .route(
            THCTL_INSTANCE_CLI_WEBSOCKET_PATH,
            get(private_channel_socket),
        )
}

pub(crate) fn is_thctl_instance_connection_path(path: &str) -> bool {
    path == THCTL_INSTANCE_CONNECTIONS_PATH
        || path.starts_with(&format!("{THCTL_INSTANCE_CONNECTIONS_PATH}/"))
        || path == THCTL_INSTANCE_BROKER_HTTP_PATH
        || path == THCTL_INSTANCE_BROKER_WEBSOCKET_PATH
        || path == THCTL_INSTANCE_CLI_WEBSOCKET_PATH
}

fn proxy_context(state: &AppState, headers: &HeaderMap) -> Result<ProxyContext, Response> {
    let expected = state.config.registration_token.as_deref().ok_or_else(|| {
        api_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "THCTL_CONNECTION_UNAVAILABLE",
            "Instance connections require a managed instance registration token.",
        )
    })?;
    let actual = bearer_token(headers).ok_or_else(|| {
        api_error(
            StatusCode::FORBIDDEN,
            "THCTL_CONNECTION_IDENTITY_REQUIRED",
            "The managed instance proxy credential is required.",
        )
    })?;
    if !tokens_match(expected, &actual) {
        return Err(api_error(
            StatusCode::FORBIDDEN,
            "THCTL_CONNECTION_IDENTITY_REQUIRED",
            "The managed instance proxy credential is invalid.",
        ));
    }
    let control_plane_id = header_text(headers, THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER);
    let user_id = header_text(headers, THCTL_INSTANCE_CONNECTIONS_USER_HEADER);
    match (control_plane_id, user_id) {
        (Some(control_plane_id), Some(user_id))
            if control_plane_id.len() <= 240 && user_id.len() <= 240 =>
        {
            Ok(ProxyContext {
                control_plane_id,
                user_id,
            })
        }
        _ => Err(api_error(
            StatusCode::FORBIDDEN,
            "THCTL_CONNECTION_IDENTITY_REQUIRED",
            "The verified Control Plane context is required.",
        )),
    }
}

fn header_text(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string)
}

fn connection_error(error: ThctlConnectionError) -> Response {
    api_error(
        StatusCode::from_u16(error.status_code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
        &error.code,
        &error.message,
    )
}

async fn snapshot(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let context = match proxy_context(&state, &headers) {
        Ok(context) => context,
        Err(response) => return response,
    };
    match state
        .thctl_instance_connections
        .snapshot_for(&context.control_plane_id)
    {
        Ok(snapshot) => Json(ApiEnvelope { data: snapshot }).into_response(),
        Err(error) => connection_error(error),
    }
}

async fn decide(
    State(state): State<AppState>,
    Path(request_ref): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let context = match proxy_context(&state, &headers) {
        Ok(context) => context,
        Err(response) => return response,
    };
    if body.len() > DECISION_BODY_LIMIT {
        return api_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "FST_ERR_CTP_BODY_TOO_LARGE",
            "Request body is too large.",
        );
    }
    let decision: ThctlInstanceConnectionDecision = match serde_json::from_slice(&body) {
        Ok(decision) => decision,
        Err(error) => {
            return api_error(
                StatusCode::BAD_REQUEST,
                "THCTL_CONNECTION_REQUEST_INVALID",
                &format!("The decision body is invalid: {error}"),
            );
        }
    };
    match state.thctl_instance_connections.decide(
        &context.control_plane_id,
        &context.control_plane_id,
        &request_ref,
        &decision,
    ) {
        Ok(result) => Json(ApiEnvelope { data: result }).into_response(),
        Err(error) => connection_error(error),
    }
}

async fn revoke(
    State(state): State<AppState>,
    Path(control_plane_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let context = match proxy_context(&state, &headers) {
        Ok(context) => context,
        Err(response) => return response,
    };
    if control_plane_id != context.control_plane_id {
        return api_error(
            StatusCode::FORBIDDEN,
            "THCTL_CONNECTION_AUTHORIZATION_REQUIRED",
            "A Control Plane can only revoke its own instance connection authorization.",
        );
    }
    if body.len() > DECISION_BODY_LIMIT {
        return api_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "FST_ERR_CTP_BODY_TOO_LARGE",
            "Request body is too large.",
        );
    }
    let body = if body.is_empty() {
        None
    } else {
        serde_json::from_slice::<Value>(&body).ok()
    };
    let expected_generation = body
        .as_ref()
        .and_then(|body| body.get("expectedGeneration"))
        .and_then(Value::as_str)
        .map(ToString::to_string)
        .or_else(|| query.get("expectedGeneration").cloned())
        .unwrap_or_default();
    let expected_authorization_revision = body
        .as_ref()
        .and_then(|body| body.get("expectedAuthorizationRevision"))
        .and_then(|value| {
            value
                .as_u64()
                .or_else(|| value.as_str().and_then(|value| value.parse().ok()))
        })
        .or_else(|| {
            query
                .get("expectedAuthorizationRevision")
                .and_then(|value| value.parse().ok())
        });
    let Some(expected_authorization_revision) = expected_authorization_revision else {
        return api_error(
            StatusCode::BAD_REQUEST,
            "THCTL_CONNECTION_REQUEST_INVALID",
            "expectedAuthorizationRevision must be a non-negative integer.",
        );
    };
    if expected_generation.is_empty() {
        return api_error(
            StatusCode::BAD_REQUEST,
            "THCTL_CONNECTION_REQUEST_INVALID",
            "expectedGeneration is required.",
        );
    }
    match state.thctl_instance_connections.revoke(
        &context.control_plane_id,
        &ThctlInstanceConnectionRevoke {
            expected_generation,
            expected_authorization_revision,
        },
    ) {
        Ok(result) => Json(ApiEnvelope { data: result }).into_response(),
        Err(error) => connection_error(error),
    }
}

async fn set_default(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> Response {
    let context = match proxy_context(&state, &headers) {
        Ok(context) => context,
        Err(response) => return response,
    };
    if body.len() > DECISION_BODY_LIMIT {
        return api_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "FST_ERR_CTP_BODY_TOO_LARGE",
            "Request body is too large.",
        );
    }
    let selection: ThctlInstanceConnectionDefault = match serde_json::from_slice(&body) {
        Ok(selection) => selection,
        Err(error) => {
            return api_error(
                StatusCode::BAD_REQUEST,
                "THCTL_CONNECTION_REQUEST_INVALID",
                &format!("The default-control-plane body is invalid: {error}"),
            );
        }
    };
    match state
        .thctl_instance_connections
        .set_default_control_plane(&context.control_plane_id, &selection)
    {
        Ok(result) => Json(ApiEnvelope { data: result }).into_response(),
        Err(error) => connection_error(error),
    }
}

async fn connect(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> Response {
    let context = match proxy_context(&state, &headers) {
        Ok(context) => context,
        Err(response) => return response,
    };
    if body.len() > DECISION_BODY_LIMIT {
        return api_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "FST_ERR_CTP_BODY_TOO_LARGE",
            "Request body is too large.",
        );
    }
    let connect: ThctlInstanceConnectionConnectAuthorize = match serde_json::from_slice(&body) {
        Ok(connect) => connect,
        Err(error) => {
            return api_error(
                StatusCode::BAD_REQUEST,
                "THCTL_CONNECTION_REQUEST_INVALID",
                &format!("The active-connect body is invalid: {error}"),
            );
        }
    };
    match state.thctl_instance_connections.connect(
        &context.control_plane_id,
        &connect.display_name,
        &connect,
    ) {
        Ok(result) => Json(ApiEnvelope { data: result }).into_response(),
        Err(error) => connection_error(error),
    }
}

async fn broker_http(
    State(state): State<AppState>,
    headers: HeaderMap,
    request: axum::extract::Request,
) -> Response {
    let broker = state.thctl_instance_http_broker.as_ref();
    let credential = match bearer_token(&headers) {
        Some(credential) if !credential.trim().is_empty() => credential.trim().to_string(),
        _ => {
            return api_error(
                StatusCode::FORBIDDEN,
                "THCTL_INSTANCE_CREDENTIAL_INVALID",
                "The managed thctl instance credential is required.",
            );
        }
    };
    let body = match to_bytes(request.into_body(), BROKER_BODY_LIMIT).await {
        Ok(body) => body,
        Err(_) => {
            return api_error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "FST_ERR_CTP_BODY_TOO_LARGE",
                "Request body is too large.",
            );
        }
    };
    let request: ThctlInstanceBrokerHttpRequest = match serde_json::from_slice(&body) {
        Ok(request) => request,
        Err(error) => {
            return api_error(
                StatusCode::BAD_REQUEST,
                "THCTL_INSTANCE_REQUEST_INVALID",
                &format!("The managed thctl request is invalid: {error}"),
            );
        }
    };
    match broker.forward_http(&credential, request).await {
        Ok(response) => {
            let mut headers = HeaderMap::new();
            for (name, value) in response.headers.iter() {
                let lower = name.to_ascii_lowercase();
                if FORWARDED_RESPONSE_HEADERS.contains(&lower.as_str()) {
                    continue;
                }
                if let (Ok(name), Ok(value)) = (
                    HeaderName::from_bytes(name.as_bytes()),
                    HeaderValue::from_str(value),
                ) {
                    headers.insert(name, value);
                }
            }
            let status = StatusCode::from_u16(response.status).unwrap_or(StatusCode::BAD_GATEWAY);
            let body = base64::Engine::decode(
                &base64::engine::general_purpose::STANDARD,
                response.body_base64,
            )
            .unwrap_or_default();
            (status, headers, Body::from(body)).into_response()
        }
        Err(error) => api_error(
            StatusCode::from_u16(error.status_code).unwrap_or(StatusCode::BAD_GATEWAY),
            &error.code,
            &error.message,
        ),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BrokerWebSocketQuery {
    path: String,
    control_plane_id: Option<String>,
    write_confirmed: Option<String>,
}

async fn broker_websocket(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<BrokerWebSocketQuery>,
    websocket: WebSocketUpgrade,
) -> Response {
    let credential = match bearer_token(&headers) {
        Some(credential) if !credential.trim().is_empty() => credential.trim().to_string(),
        _ => {
            return api_error(
                StatusCode::FORBIDDEN,
                "THCTL_INSTANCE_CREDENTIAL_INVALID",
                "The managed thctl instance credential is required.",
            );
        }
    };
    let protocols = headers
        .get("sec-websocket-protocol")
        .and_then(|value| value.to_str().ok())
        .map(|value| {
            value
                .split(',')
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(ToString::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let broker = state.thctl_instance_http_broker.clone();
    websocket
        .max_message_size(THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES)
        .max_frame_size(THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES)
        .on_upgrade(move |socket| async move {
            let mut bridge = match broker
                .begin_web_socket(
                    &credential,
                    &query.path,
                    protocols,
                    query.control_plane_id.as_deref(),
                    query.write_confirmed.as_deref() == Some("1"),
                )
                .await
            {
                Ok(bridge) => bridge,
                Err(error) => {
                    close_with_reason(socket, 1008, &error.message).await;
                    return;
                }
            };
            let deadline = tokio::time::sleep(ATTACH_TIMEOUT);
            tokio::pin!(deadline);
            let mut socket = socket;
            let mut pending = Vec::new();
            let mut pending_bytes = 0;
            let peer = loop {
                let result = tokio::select! {
                    biased;
                    close = wait_for_attachment_close(&mut bridge.close) => Err(close),
                    result = &mut bridge.attached => result.map_err(|_| (1011, "The Control Plane closed the pending WebSocket attachment.".into())),
                    _ = &mut deadline => Err((1011, "The Control Plane did not attach the WebSocket.".into())),
                    incoming = socket.recv() => {
                        let frame = match incoming {
                            Some(Ok(frame @ (Message::Text(_) | Message::Binary(_)))) => frame,
                            Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                            _ => break None,
                        };
                        pending_bytes += match &frame {
                            Message::Text(text) => text.len(),
                            Message::Binary(data) => data.len(),
                            _ => 0,
                        };
                        if pending.len() >= ATTACH_MAX_PENDING_FRAMES || pending_bytes > ATTACH_MAX_PENDING_BYTES {
                            Err((1013, "Too much data queued before the WebSocket attached.".into()))
                        } else {
                            pending.push(frame);
                            continue;
                        }
                    }
                };
                break match result {
                    Ok(peer) => Some((socket, peer)),
                    Err((code, reason)) => {
                        close_with_reason(socket, code, &reason).await;
                        None
                    }
                };
            };
            if let Some((local, peer)) = peer {
                bridge_thctl_websockets(local, peer, pending, &mut bridge.close).await;
            }
            broker.close_web_socket(bridge.stream_id, &bridge.control_plane_id).await;
        })
        .into_response()
}

async fn wait_for_attachment_close(
    receiver: &mut watch::Receiver<Option<(u16, String)>>,
) -> (u16, String) {
    if receiver.wait_for(Option::is_some).await.is_err() {
        return (1011, "The Control Plane disconnected.".into());
    }
    receiver
        .borrow()
        .clone()
        .unwrap_or((1011, "The Control Plane disconnected.".into()))
}

async fn bridge_thctl_websockets(
    local: WebSocket,
    mut peer: WebSocket,
    pending: Vec<Message>,
    close: &mut watch::Receiver<Option<(u16, String)>>,
) {
    if peer
        .send(Message::Text(THCTL_INSTANCE_WEBSOCKET_ATTACHED.into()))
        .await
        .is_err()
    {
        close_with_reason(
            local,
            1011,
            "The Control Plane could not attach the WebSocket.",
        )
        .await;
        return;
    }
    let (mut local_out, local_in) = local.split();
    let (mut peer_out, peer_in) = peer.split();
    let local_in = futures_util::stream::iter(pending.into_iter().map(Ok)).chain(local_in);
    let outcome = tokio::select! {
        biased;
        close = wait_for_attachment_close(close) => (None, close),
        close = forward_websocket_messages(local_in, &mut peer_out) => (Some(true), close),
        close = forward_websocket_messages(peer_in, &mut local_out) => (Some(false), close),
    };
    let (code, reason) = outcome.1;
    let frame = Message::Close(Some(CloseFrame {
        code,
        reason: reason
            .chars()
            .scan(0, |len, character| {
                *len += character.len_utf8();
                (*len <= 123).then_some(character)
            })
            .collect::<String>()
            .into(),
    }));
    let _ = tokio::time::timeout(Duration::from_secs(1), async {
        if outcome.0 != Some(true) {
            let _ = local_out.send(frame.clone()).await;
        }
        if outcome.0 != Some(false) {
            let _ = peer_out.send(frame).await;
        }
    })
    .await;
}

async fn forward_websocket_messages(
    mut source: impl futures_util::Stream<Item = Result<Message, axum::Error>> + Unpin,
    destination: &mut futures_util::stream::SplitSink<WebSocket, Message>,
) -> (u16, String) {
    while let Some(Ok(message)) = source.next().await {
        match &message {
            Message::Close(frame) => {
                return frame
                    .as_ref()
                    .map(|frame| (frame.code, frame.reason.to_string()))
                    .unwrap_or((1000, String::new()))
            }
            Message::Text(text) if text.len() > THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES => {
                return (1009, "WebSocket message is too large.".into())
            }
            Message::Binary(bytes) if bytes.len() > THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES => {
                return (1009, "WebSocket message is too large.".into())
            }
            Message::Text(_) | Message::Binary(_) => {
                if destination.send(message).await.is_err() {
                    return (1011, "The WebSocket transfer failed.".into());
                }
            }
            Message::Ping(_) | Message::Pong(_) => {}
        }
    }
    (1001, "The WebSocket peer disconnected.".into())
}

#[allow(clippy::too_many_arguments)]
async fn private_channel_socket(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<AttachmentQuery>,
    websocket: WebSocketUpgrade,
) -> Response {
    let context = proxy_context(&state, &headers);
    let websocket = if query.attach.is_some() {
        websocket
            .max_message_size(THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES)
            .max_frame_size(THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES)
    } else {
        websocket
    };
    websocket
        .on_upgrade(move |socket| async move {
            if let Some(attachment_id) = query.attach {
                let Ok(context) = context else {
                    close_with_reason(
                        socket,
                        1008,
                        "The verified Control Plane context is required.",
                    )
                    .await;
                    return;
                };
                if attachment_id.len() != 43
                    || !attachment_id
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
                {
                    close_with_reason(
                        socket,
                        1008,
                        "Unknown or expired thctl WebSocket attachment.",
                    )
                    .await;
                    return;
                }
                if let Err(socket) = state
                    .thctl_instance_http_broker
                    .attach_web_socket(&context.control_plane_id, &attachment_id, socket)
                    .await
                {
                    close_with_reason(
                        socket,
                        1008,
                        "Unknown or expired thctl WebSocket attachment.",
                    )
                    .await;
                }
                return;
            }
            handle_private_channel(state, socket, context).await;
        })
        .into_response()
}

#[derive(Deserialize)]
struct AttachmentQuery {
    attach: Option<String>,
}

async fn handle_private_channel(
    state: AppState,
    socket: WebSocket,
    context: Result<ProxyContext, Response>,
) {
    let context = match context {
        Ok(context) => context,
        Err(response) => {
            close_with_reason(socket, 1008, &response_message(&response)).await;
            return;
        }
    };
    let (mut sink, mut stream) = socket.split();
    let (outbound, mut outbound_rx) = mpsc::channel::<ThctlInstanceChannelFrame>(OUTBOUND_CAPACITY);
    let mut changed = state.thctl_instance_connections.subscribe();
    let mut attachment: Option<(
        String,
        crate::thctl_instance_connections::ThctlChannelAttachment,
    )> = None;
    let hello_deadline = Instant::now() + HELLO_TIMEOUT;
    let mut authorization_closed = false;

    loop {
        let close_receiver = attachment
            .as_ref()
            .map(|(_, attachment)| attachment.close.clone());
        tokio::select! {
            message = stream.next() => {
                let Some(Ok(message)) = message else { break; };
                match message {
                    Message::Close(frame) => {
                        authorization_closed = frame.is_some_and(|frame| frame.code == 1008);
                        break;
                    }
                    Message::Ping(payload) => {
                        let _ = sink.send(Message::Pong(payload)).await;
                    }
                    Message::Binary(bytes) => {
                        let Some((control_plane_id, _)) = attachment.as_ref() else {
                            let _ = send_frame(&mut sink, &ThctlInstanceControlMessage::error(
                                "THCTL_CONNECTION_NOT_READY",
                                "The channel handshake has not completed.",
                            )).await;
                            continue;
                        };
                        if is_thctl_instance_stream_data_frame(&bytes) {
                            state
                                .thctl_instance_http_broker
                                .receive_data_frame(&control_plane_id.clone(), &bytes)
                                .await;
                        }
                    }
                    Message::Text(text) => {
                        let Ok(frame) = serde_json::from_str::<ThctlInstanceControlMessage>(&text) else {
                            let _ = send_frame(&mut sink, &ThctlInstanceControlMessage::error(
                                "THCTL_CONNECTION_FRAME_INVALID",
                                "The channel frame is not valid JSON.",
                            )).await;
                            continue;
                        };
                        match frame {
                            ThctlInstanceControlMessage::Hello { protocol_version, control_plane_id, display_name, address, .. } => {
                                if attachment.is_some() {
                                    let _ = send_frame(&mut sink, &ThctlInstanceControlMessage::error(
                                        "THCTL_CONNECTION_ALREADY_READY",
                                        "The channel handshake was already completed.",
                                    )).await;
                                    continue;
                                }
                                if protocol_version != THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION
                                    || control_plane_id != context.control_plane_id
                                {
                                    let _ = sink.send(Message::Close(Some(CloseFrame {
                                        code: 1008,
                                        reason: "The channel hello does not match the verified Control Plane identity.".into(),
                                    }))).await;
                                    return;
                                }
                                match state.thctl_instance_connections.attach_channel(
                                    &control_plane_id,
                                    &display_name,
                                    address.as_deref(),
                                    outbound.clone(),
                                ) {
                                    Ok(attached) => {
                                        let ready = ThctlInstanceControlMessage::ready(
                                            state.thctl_instance_connections.instance_id(),
                                            state.thctl_instance_connections.generation(),
                                            attached.revision,
                                        );
                                        let _ = send_frame(&mut sink, &ready).await;
                                        attachment = Some((control_plane_id, attached));
                                    }
                                    Err(error) => {
                                        let _ = send_frame(&mut sink, &ThctlInstanceControlMessage::error(
                                            error.code,
                                            error.message,
                                        )).await;
                                        let _ = sink.send(Message::Close(Some(CloseFrame {
                                            code: 1008,
                                            reason: "The Control Plane is not authorized for this instance.".into(),
                                        }))).await;
                                        return;
                                    }
                                }
                            }
                            frame @ (ThctlInstanceControlMessage::StreamOpen { .. }
                                | ThctlInstanceControlMessage::StreamOpened { .. }
                                | ThctlInstanceControlMessage::StreamEnd { .. }
                                | ThctlInstanceControlMessage::StreamPause { .. }
                                | ThctlInstanceControlMessage::StreamResume { .. }
                                | ThctlInstanceControlMessage::StreamCancel { .. }
                                | ThctlInstanceControlMessage::StreamClose { .. }
                                | ThctlInstanceControlMessage::StreamError { .. }) => {
                                let Some((control_plane_id, _)) = attachment.as_ref() else {
                                    let _ = send_frame(&mut sink, &ThctlInstanceControlMessage::error(
                                        "THCTL_CONNECTION_NOT_READY",
                                        "The channel handshake has not completed.",
                                    )).await;
                                    continue;
                                };
                                state
                                    .thctl_instance_http_broker
                                    .receive_control_frame(&control_plane_id.clone(), frame)
                                    .await;
                            }
                            other => {
                                let _ = send_frame(&mut sink, &ThctlInstanceControlMessage::error(
                                    "THCTL_CONNECTION_FRAME_INVALID",
                                    &format!("Unsupported channel frame type: {}", frame_type(&other)),
                                )).await;
                            }
                        }
                    }
                    _ => {}
                }
            }
            frame = outbound_rx.recv() => {
                let Some(frame) = frame else { break; };
                let sent = match frame {
                    ThctlInstanceChannelFrame::Control(frame) => send_frame(&mut sink, &frame).await,
                    ThctlInstanceChannelFrame::Binary(bytes) => {
                        sink.send(Message::Binary(bytes.into())).await.map_err(|_| ())
                    }
                };
                if sent.is_err() {
                    break;
                }
            }
            event = changed.recv() => {
                match event {
                    Ok(event) => {
                        if attachment.is_some() && send_json_sink(&mut sink, &event).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            close = wait_for_close(close_receiver) => {
                if let Some(close) = close {
                    authorization_closed = close.code == 1008;
                    let _ = sink.send(Message::Close(Some(CloseFrame {
                        code: close.code,
                        reason: close.reason.into(),
                    }))).await;
                }
                break;
            }
            _ = tokio::time::sleep_until(tokio::time::Instant::from_std(hello_deadline)), if attachment.is_none() => {
                let _ = sink.send(Message::Close(Some(CloseFrame {
                    code: 1008,
                    reason: "The instance connection hello timed out.".into(),
                }))).await;
                break;
            }
        }
    }

    if let Some((control_plane_id, attached)) = attachment {
        let current = state
            .thctl_instance_connections
            .authorized_connections()
            .into_iter()
            .find(|connection| connection.control_plane_id == control_plane_id);
        let was_current = current.as_ref().is_none_or(|connection| {
            connection
                .channel_id
                .is_none_or(|channel_id| channel_id == attached.channel_id)
        });
        state
            .thctl_instance_connections
            .detach_channel(&control_plane_id, attached.channel_id);
        if was_current {
            state
                .thctl_instance_http_broker
                .channel_closed(
                    &control_plane_id,
                    if authorization_closed || current.is_none() {
                        1008
                    } else {
                        1011
                    },
                )
                .await;
        }
    }
}

async fn wait_for_close(
    receiver: Option<watch::Receiver<Option<crate::thctl_instance_connections::ThctlChannelClose>>>,
) -> Option<crate::thctl_instance_connections::ThctlChannelClose> {
    let Some(mut receiver) = receiver else {
        return std::future::pending::<Option<crate::thctl_instance_connections::ThctlChannelClose>>().await;
    };
    if let Some(close) = receiver.borrow().clone() {
        return Some(close);
    }
    let _ = receiver.changed().await;
    let close = receiver.borrow().clone();
    close
}

fn frame_type(frame: &ThctlInstanceControlMessage) -> &'static str {
    match frame {
        ThctlInstanceControlMessage::Hello { .. } => "hello",
        ThctlInstanceControlMessage::Ready { .. } => "ready",
        ThctlInstanceControlMessage::Changed { .. } => "thctl.instance-connections.changed",
        ThctlInstanceControlMessage::Error { .. } => "error",
        _ => "stream-control",
    }
}

async fn send_frame(
    sink: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    frame: &ThctlInstanceControlMessage,
) -> Result<(), ()> {
    let text = serde_json::to_string(frame).map_err(|_| ())?;
    sink.send(Message::Text(text.into())).await.map_err(|_| ())
}

async fn send_json_sink(
    sink: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    value: &impl serde::Serialize,
) -> Result<(), ()> {
    let text = serde_json::to_string(value).map_err(|_| ())?;
    sink.send(Message::Text(text.into())).await.map_err(|_| ())
}

async fn close_with_reason(mut socket: WebSocket, code: u16, reason: &str) {
    let _ = socket
        .send(Message::Close(Some(CloseFrame {
            code,
            reason: reason.to_string().into(),
        })))
        .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::{oneshot, Mutex};
    use tokio_tungstenite::{connect_async, tungstenite::Message as ClientMessage};

    #[tokio::test]
    async fn thctl_instance_data_socket_preserves_whole_messages_and_revocation() {
        tokio::time::timeout(Duration::from_secs(5), async {
            let (local, local_rx) = oneshot::channel();
            let (peer, peer_rx) = oneshot::channel();
            let local = std::sync::Arc::new(Mutex::new(Some(local)));
            let peer = std::sync::Arc::new(Mutex::new(Some(peer)));
            let app = Router::new()
                .route("/local", get(move |websocket: WebSocketUpgrade| {
                    let local = local.clone();
                    async move { websocket.on_upgrade(move |socket| async move {
                        local.lock().await.take().unwrap().send(socket).unwrap();
                    }) }
                }))
                .route("/peer", get(move |websocket: WebSocketUpgrade| {
                    let peer = peer.clone();
                    async move { websocket.on_upgrade(move |socket| async move {
                        peer.lock().await.take().unwrap().send(socket).unwrap();
                    }) }
                }));
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = format!("ws://{}", listener.local_addr().unwrap());
            let server = tokio::spawn(async move { axum::serve(listener, app).await });
            let (mut local_client, _) = connect_async(format!("{origin}/local")).await.unwrap();
            let (mut peer_client, _) = connect_async(format!("{origin}/peer")).await.unwrap();
            let (close, mut close_rx) = watch::channel(None);
            let bridge = tokio::spawn(async move {
                bridge_thctl_websockets(local_rx.await.unwrap(), peer_rx.await.unwrap(), vec![Message::Text("early input".into())], &mut close_rx).await;
            });
            assert_eq!(peer_client.next().await.unwrap().unwrap().into_text().unwrap(), THCTL_INSTANCE_WEBSOCKET_ATTACHED);
            assert_eq!(peer_client.next().await.unwrap().unwrap().into_text().unwrap(), "early input");
            let payload = vec![0xf7; 384 * 1024];
            local_client.send(ClientMessage::Binary(payload.clone().into())).await.unwrap();
            assert_eq!(peer_client.next().await.unwrap().unwrap().into_data(), payload);
            peer_client.send(ClientMessage::Text("subscribed".into())).await.unwrap();
            assert_eq!(local_client.next().await.unwrap().unwrap().into_text().unwrap(), "subscribed");
            close.send_replace(Some((1008, "Authorization changed.".into())));
            for message in [local_client.next().await.unwrap().unwrap(), peer_client.next().await.unwrap().unwrap()] {
                assert!(matches!(message, ClientMessage::Close(Some(frame)) if u16::from(frame.code) == 1008));
            }
            bridge.await.unwrap();
            server.abort();
        }).await.unwrap();
    }
}

fn response_message(response: &Response) -> String {
    response
        .status()
        .canonical_reason()
        .unwrap_or("Instance connection authorization failed.")
        .to_string()
}

use crate::{
    server::{api_error, bearer_token, tokens_match},
    state::AppState,
    thctl_instance_connections::ThctlConnectionError,
    thctl_instance_http_broker::ThctlWebSocketEvent,
};
use axum::{
    body::{to_bytes, Body, Bytes},
    extract::{
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use controlled_instance_protocol::{
    thctl_instance_control::{
        is_thctl_instance_stream_data_frame, ThctlInstanceBrokerHttpRequest,
        ThctlInstanceChannelFrame, ThctlInstanceControlMessage, THCTL_INSTANCE_BROKER_HTTP_PATH,
        THCTL_INSTANCE_BROKER_WEBSOCKET_PATH, THCTL_INSTANCE_CLI_WEBSOCKET_PATH,
    },
    ApiEnvelope, ThctlInstanceConnectionDecision, ThctlInstanceConnectionRevoke,
    ThctlInstanceConnectionsChangedEvent, THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER,
    THCTL_INSTANCE_CONNECTIONS_EVENTS_PATH, THCTL_INSTANCE_CONNECTIONS_PATH,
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
        .route(THCTL_INSTANCE_CONNECTIONS_EVENTS_PATH, get(events_socket))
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

async fn events_socket(
    State(state): State<AppState>,
    headers: HeaderMap,
    websocket: WebSocketUpgrade,
) -> Response {
    let context = proxy_context(&state, &headers);
    websocket
        .on_upgrade(move |socket| async move {
            let context = match context {
                Ok(context) => context,
                Err(response) => {
                    close_with_reason(socket, 1008, &response_message(&response)).await;
                    return;
                }
            };
            let _ = context;
            let mut socket = socket;
            let mut receiver = state.thctl_instance_connections.subscribe();
            let current = changed_event(&state, state.thctl_instance_connections.revision());
            let _ = send_json(&mut socket, &current).await;
            loop {
                tokio::select! {
                    message = socket.recv() => {
                        match message {
                            Some(Ok(Message::Close(_))) | None => break,
                            Some(Ok(Message::Ping(payload))) => {
                                let _ = socket.send(Message::Pong(payload)).await;
                            }
                            Some(Ok(_)) => {}
                            Some(Err(_)) => break,
                        }
                    }
                    event = receiver.recv() => {
                        match event {
                            Ok(event) => {
                                if send_json(&mut socket, &event).await.is_err() {
                                    break;
                                }
                            }
                            Err(broadcast::error::RecvError::Lagged(_)) => {
                                let current = changed_event(
                                    &state,
                                    state.thctl_instance_connections.revision(),
                                );
                                if send_json(&mut socket, &current).await.is_err() {
                                    break;
                                }
                            }
                            Err(broadcast::error::RecvError::Closed) => break,
                        }
                    }
                }
            }
        })
        .into_response()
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
            let mut socket = socket;
            let mut local_close = (1000_u16, String::new());
            let stream_id = bridge.stream_id;
            let control_plane_id = bridge.control_plane_id.clone();
            let mut remote_closed = false;

            loop {
                tokio::select! {
                    event = bridge.events.recv() => {
                        let Some(event) = event else { break; };
                        match event {
                            ThctlWebSocketEvent::Opened => {}
                            ThctlWebSocketEvent::Message { data, binary } => {
                                if send_local_websocket_frame(&mut socket, data, binary).await.is_err() {
                                    break;
                                }
                            }
                            ThctlWebSocketEvent::Pause | ThctlWebSocketEvent::Resume => {}
                            ThctlWebSocketEvent::Close { code, reason } => {
                                remote_closed = true;
                                let _ = socket.send(Message::Close(Some(CloseFrame { code, reason: reason.into() }))).await;
                                break;
                            }
                            ThctlWebSocketEvent::Failed { code, reason } => {
                                remote_closed = true;
                                let _ = socket.send(Message::Close(Some(CloseFrame { code, reason: reason.into() }))).await;
                                break;
                            }
                        }
                    }
                    message = socket.recv() => {
                        let Some(Ok(message)) = message else { break; };
                        match message {
                            Message::Text(text) => {
                                let data = text.as_bytes().to_vec();
                                if broker.send_web_socket_message(stream_id, &control_plane_id, &data, false).await.is_err() {
                                    local_close = (1011, "The instance broker connection closed.".to_string());
                                    break;
                                }
                            }
                            Message::Binary(data) => {
                                let data = data.to_vec();
                                if broker.send_web_socket_message(stream_id, &control_plane_id, &data, true).await.is_err() {
                                    local_close = (1011, "The instance broker connection closed.".to_string());
                                    break;
                                }
                            }
                            Message::Ping(payload) => {
                                let _ = socket.send(Message::Pong(payload)).await;
                            }
                            Message::Close(frame) => {
                                if let Some(frame) = frame {
                                    local_close = (frame.code, frame.reason.to_string());
                                }
                                break;
                            }
                            Message::Pong(_) => {}
                        }
                    }
                }
                broker
                    .web_socket_event_drained(&control_plane_id, stream_id)
                    .await;
            }
            if !remote_closed {
                broker
                    .close_web_socket(stream_id, &control_plane_id, local_close.0, &local_close.1)
                    .await;
            }
        })
        .into_response()
}

async fn send_local_websocket_frame(
    socket: &mut WebSocket,
    data: Vec<u8>,
    binary: bool,
) -> Result<(), ()> {
    if binary {
        socket
            .send(Message::Binary(data.into()))
            .await
            .map_err(|_| ())
    } else {
        match String::from_utf8(data) {
            Ok(text) => socket
                .send(Message::Text(text.into()))
                .await
                .map_err(|_| ()),
            Err(_) => socket
                .send(Message::Close(Some(CloseFrame {
                    code: 1007,
                    reason: "The Control Plane sent invalid UTF-8 for a text message.".into(),
                })))
                .await
                .map_err(|_| ()),
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn private_channel_socket(
    State(state): State<AppState>,
    headers: HeaderMap,
    websocket: WebSocketUpgrade,
) -> Response {
    let context = proxy_context(&state, &headers);
    websocket
        .on_upgrade(move |socket| async move {
            handle_private_channel(state, socket, context).await;
        })
        .into_response()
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

    loop {
        let close_receiver = attachment
            .as_ref()
            .map(|(_, attachment)| attachment.close.clone());
        tokio::select! {
            message = stream.next() => {
                let Some(Ok(message)) = message else { break; };
                match message {
                    Message::Close(_) => break,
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
                            ThctlInstanceControlMessage::Hello { protocol_version, control_plane_id, display_name, .. } => {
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
        let was_current = state
            .thctl_instance_connections
            .authorized_connections()
            .iter()
            .find(|connection| connection.control_plane_id == control_plane_id)
            .map(|connection| {
                connection
                    .channel_id
                    .is_none_or(|channel_id| channel_id == attached.channel_id)
            })
            .unwrap_or(true);
        state
            .thctl_instance_connections
            .detach_channel(&control_plane_id, attached.channel_id);
        if was_current {
            state
                .thctl_instance_http_broker
                .channel_closed(&control_plane_id)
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

fn changed_event(state: &AppState, revision: u64) -> ThctlInstanceConnectionsChangedEvent {
    ThctlInstanceConnectionsChangedEvent::new(
        state.thctl_instance_connections.instance_id(),
        state.thctl_instance_connections.generation(),
        revision,
    )
}

async fn send_frame(
    sink: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    frame: &ThctlInstanceControlMessage,
) -> Result<(), ()> {
    let text = serde_json::to_string(frame).map_err(|_| ())?;
    sink.send(Message::Text(text.into())).await.map_err(|_| ())
}

async fn send_json(socket: &mut WebSocket, value: &impl serde::Serialize) -> Result<(), ()> {
    let text = serde_json::to_string(value).map_err(|_| ())?;
    socket
        .send(Message::Text(text.into()))
        .await
        .map_err(|_| ())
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

fn response_message(response: &Response) -> String {
    response
        .status()
        .canonical_reason()
        .unwrap_or("Instance connection authorization failed.")
        .to_string()
}

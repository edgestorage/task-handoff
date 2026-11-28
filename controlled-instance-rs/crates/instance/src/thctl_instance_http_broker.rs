use axum::extract::ws::WebSocket;
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine as _,
};
use controlled_instance_protocol::{
    thctl_instance_control::{
        decode_thctl_instance_stream_data_frame, encode_thctl_instance_stream_data_frame,
        ThctlInstanceBrokerHttpRequest, ThctlInstanceBrokerHttpResponse, ThctlInstanceChannelFrame,
        ThctlInstanceControlError, ThctlInstanceControlMessage, ThctlInstanceHttpHeaders,
        ThctlInstanceStreamDataFrame, ThctlInstanceStreamKind, THCTL_INSTANCE_CLI_CREDENTIAL_ENV,
        THCTL_INSTANCE_CLI_ENDPOINT_ENV, THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES,
        THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES, THCTL_INSTANCE_STREAM_MAX_STREAMS,
    },
    ThctlInstanceConnectionState,
};
use rand::RngCore;
use serde_json::json;
use std::{collections::BTreeMap, sync::Arc, time::Duration};
use subtle::ConstantTimeEq;
use tokio::sync::{mpsc, oneshot, watch};
use url::Url;

use crate::thctl_instance_connections::{ThctlAuthorizedConnection, ThctlConnectionError};

const DEFAULT_HTTP_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_PENDING_REQUESTS: usize = THCTL_INSTANCE_STREAM_MAX_STREAMS;
const MAX_HTTP_HEADERS: usize = 64;
const MAX_HTTP_HEADER_VALUE_BYTES: usize = 8_192;
const MAX_HTTP_PATH_BYTES: usize = 4_096;
const MAX_HTTP_BODY_BASE64_BYTES: usize = 24 * 1024 * 1024;

type PendingHttpResponse = Result<ThctlInstanceBrokerHttpResponse, ThctlConnectionError>;

struct PendingHttp {
    control_plane_id: String,
    respond: oneshot::Sender<PendingHttpResponse>,
    status: Option<u16>,
    headers: Option<ThctlInstanceHttpHeaders>,
    chunks: Vec<u8>,
}

struct WebSocketStream {
    control_plane_id: String,
    channel_id: Option<u64>,
    attachment_id: String,
    sender: mpsc::Sender<ThctlInstanceChannelFrame>,
    attached: Option<oneshot::Sender<WebSocket>>,
    close: watch::Sender<Option<(u16, String)>>,
}

#[derive(Default)]
struct BrokerState {
    next_stream_id: u32,
    pending_http: BTreeMap<u32, PendingHttp>,
    web_sockets: BTreeMap<u32, WebSocketStream>,
}

#[derive(Debug)]
pub struct ThctlWebSocketBridge {
    pub stream_id: u32,
    pub control_plane_id: String,
    pub attached: oneshot::Receiver<WebSocket>,
    pub close: watch::Receiver<Option<(u16, String)>>,
}

/// Instance-local bridge for ordinary `thctl` HTTP and WebSocket commands. The
/// credential is ambient to the controlled instance, while every stream still
/// requires a live Control Plane connection approved by the user. The Control
/// Plane re-checks each logical stream against the current approver.
pub struct ThctlInstanceHttpBroker {
    connections: Arc<dyn Fn() -> Vec<ThctlAuthorizedConnection> + Send + Sync>,
    default_control_plane_id: Arc<dyn Fn() -> Option<String> + Send + Sync>,
    credential: String,
    http_timeout: Duration,
    state: tokio::sync::Mutex<BrokerState>,
}

impl ThctlInstanceHttpBroker {
    pub fn new(connections: Arc<dyn Fn() -> Vec<ThctlAuthorizedConnection> + Send + Sync>) -> Self {
        Self::with_options(connections, random_credential(), DEFAULT_HTTP_TIMEOUT)
    }

    pub fn with_options(
        connections: Arc<dyn Fn() -> Vec<ThctlAuthorizedConnection> + Send + Sync>,
        credential: impl Into<String>,
        http_timeout: Duration,
    ) -> Self {
        Self {
            connections,
            default_control_plane_id: Arc::new(|| None),
            credential: credential.into(),
            http_timeout,
            state: tokio::sync::Mutex::new(BrokerState {
                next_stream_id: 1,
                ..BrokerState::default()
            }),
        }
    }

    pub fn with_default_control_plane(
        mut self,
        default_control_plane_id: Arc<dyn Fn() -> Option<String> + Send + Sync>,
    ) -> Self {
        self.default_control_plane_id = default_control_plane_id;
        self
    }

    pub fn environment(&self, endpoint: &str) -> BTreeMap<String, String> {
        BTreeMap::from([
            (
                THCTL_INSTANCE_CLI_ENDPOINT_ENV.to_string(),
                endpoint.to_string(),
            ),
            (
                THCTL_INSTANCE_CLI_CREDENTIAL_ENV.to_string(),
                self.credential.clone(),
            ),
        ])
    }

    pub fn authenticate(&self, credential: &str) -> Result<(), ThctlConnectionError> {
        if constant_time_eq(&self.credential, credential) {
            return Ok(());
        }
        Err(ThctlConnectionError::new(
            "THCTL_INSTANCE_CREDENTIAL_INVALID",
            "The managed thctl instance credential is invalid.",
            403,
        ))
    }

    pub async fn forward_http(
        &self,
        credential: &str,
        request: ThctlInstanceBrokerHttpRequest,
    ) -> Result<ThctlInstanceBrokerHttpResponse, ThctlConnectionError> {
        self.authenticate(credential)?;
        if !matches!(request.method.as_str(), "GET" | "HEAD")
            && request.write_confirmed != Some(true)
        {
            return Err(ThctlConnectionError::new(
                "THCTL_INSTANCE_WRITE_CONFIRMATION_REQUIRED",
                "This thctl command changes remote state and requires --yes.",
                400,
            ));
        }
        validate_broker_request(&request)?;
        let target = normalized_target_path(&request.path)
            .ok_or_else(|| invalid_request("The managed thctl request path is invalid."))?;
        let connection = self.select_connection(request.control_plane_id.as_deref())?;
        let sender = connection.sender.clone().ok_or_else(channel_unavailable)?;
        let body = request
            .body_base64
            .as_deref()
            .map(|body| STANDARD.decode(body))
            .transpose()
            .map_err(|_| invalid_request("The managed thctl request body is not valid base64."))?
            .unwrap_or_default();
        if body.len() > THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES {
            return Err(ThctlConnectionError::new(
                "THCTL_INSTANCE_REQUEST_TOO_LARGE",
                "The managed thctl request body is too large.",
                413,
            ));
        }

        let (stream_id, response_rx, _) = {
            let mut state = self.state.lock().await;
            let stream_id = allocate_stream_id(&mut state)?;
            let (respond, response_rx) = oneshot::channel();
            state.pending_http.insert(
                stream_id,
                PendingHttp {
                    control_plane_id: connection.control_plane_id.clone(),
                    respond,
                    status: None,
                    headers: None,
                    chunks: Vec::new(),
                },
            );
            (stream_id, response_rx, ())
        };

        let send_result = (|| -> Result<(), ThctlConnectionError> {
            send_control(
                &sender,
                ThctlInstanceControlMessage::stream_open_http(
                    stream_id,
                    &request.method,
                    &target,
                    clean_headers(&request.headers),
                    request.write_confirmed,
                ),
            )?;
            send_data_chunks(&sender, stream_id, &body, true)?;
            send_control(&sender, ThctlInstanceControlMessage::stream_end(stream_id))
        })();
        if let Err(error) = send_result {
            self.state.lock().await.pending_http.remove(&stream_id);
            return Err(error);
        }

        match tokio::time::timeout(self.http_timeout, response_rx).await {
            Ok(Ok(response)) => response,
            Ok(Err(_)) => Err(ThctlConnectionError::new(
                "THCTL_INSTANCE_REQUEST_CANCELLED",
                "Managed thctl request was cancelled.",
                499,
            )),
            Err(_) => {
                self.state.lock().await.pending_http.remove(&stream_id);
                let _ = send_control(
                    &sender,
                    ThctlInstanceControlMessage::stream_cancel(
                        stream_id,
                        Some("Managed thctl request timed out.".to_string()),
                    ),
                );
                Err(ThctlConnectionError::new(
                    "THCTL_INSTANCE_HTTP_TIMEOUT",
                    "The Control Plane did not answer the managed thctl request in time.",
                    504,
                ))
            }
        }
    }

    pub async fn begin_web_socket(
        &self,
        credential: &str,
        path: &str,
        protocols: Vec<String>,
        control_plane_id: Option<&str>,
        write_confirmed: bool,
    ) -> Result<ThctlWebSocketBridge, ThctlConnectionError> {
        self.authenticate(credential)?;
        let target = normalized_target_path(path).ok_or_else(|| {
            ThctlConnectionError::new(
                "THCTL_INSTANCE_WEBSOCKET_FORBIDDEN",
                "This Control Plane WebSocket target is not available through the instance broker.",
                403,
            )
        })?;
        let pathname = target.split('?').next().unwrap_or(&target);
        if !web_socket_target_allowed(pathname) {
            return Err(ThctlConnectionError::new(
                "THCTL_INSTANCE_WEBSOCKET_FORBIDDEN",
                "This Control Plane WebSocket target is not available through the instance broker.",
                403,
            ));
        }
        if is_shell_target(pathname) && !write_confirmed {
            return Err(ThctlConnectionError::new(
                "THCTL_INSTANCE_WRITE_CONFIRMATION_REQUIRED",
                "Interactive instance execution requires --yes.",
                400,
            ));
        }
        let connection = self.select_connection(control_plane_id)?;
        let sender = connection.sender.clone().ok_or_else(channel_unavailable)?;
        let attachment_id = random_credential();
        let (attached, attached_rx) = oneshot::channel();
        let (close, close_rx) = watch::channel(None);
        let stream_id = {
            let mut state = self.state.lock().await;
            let stream_id = allocate_stream_id(&mut state)?;
            state.web_sockets.insert(
                stream_id,
                WebSocketStream {
                    control_plane_id: connection.control_plane_id.clone(),
                    channel_id: connection.channel_id,
                    attachment_id: attachment_id.clone(),
                    sender: sender.clone(),
                    attached: Some(attached),
                    close,
                },
            );
            stream_id
        };
        if let Err(error) = send_control(
            &sender,
            ThctlInstanceControlMessage::stream_open_websocket(
                stream_id,
                target,
                protocols,
                (write_confirmed).then_some(true),
                attachment_id,
            ),
        ) {
            self.state.lock().await.web_sockets.remove(&stream_id);
            return Err(error);
        }
        Ok(ThctlWebSocketBridge {
            stream_id,
            control_plane_id: connection.control_plane_id,
            attached: attached_rx,
            close: close_rx,
        })
    }

    pub async fn attach_web_socket(
        &self,
        control_plane_id: &str,
        attachment_id: &str,
        socket: WebSocket,
    ) -> Result<(), WebSocket> {
        let channel_id = self
            .connection(control_plane_id)
            .and_then(|connection| connection.channel_id);
        let mut state = self.state.lock().await;
        let Some(attachment) = state
            .web_sockets
            .values_mut()
            .find(|stream| {
                stream.control_plane_id == control_plane_id
                    && channel_id.is_some()
                    && stream.channel_id == channel_id
                    && stream.attachment_id == attachment_id
            })
            .and_then(|stream| stream.attached.take())
        else {
            return Err(socket);
        };
        attachment.send(socket)
    }

    pub async fn close_web_socket(&self, stream_id: u32, control_plane_id: &str) {
        let mut state = self.state.lock().await;
        if state
            .web_sockets
            .get(&stream_id)
            .is_some_and(|stream| stream.control_plane_id == control_plane_id)
        {
            if let Some(stream) = state.web_sockets.remove(&stream_id) {
                let _ = send_control(
                    &stream.sender,
                    ThctlInstanceControlMessage::stream_cancel(stream_id, None),
                );
            }
        }
    }

    pub async fn receive_control_frame(
        &self,
        control_plane_id: &str,
        frame: ThctlInstanceControlMessage,
    ) {
        let Some(stream_id) = frame.stream_id() else {
            return;
        };
        match frame {
            ThctlInstanceControlMessage::StreamOpened {
                kind: ThctlInstanceStreamKind::Http,
                status,
                headers,
                ..
            } => {
                let mut state = self.state.lock().await;
                let Some(pending) = state
                    .pending_http
                    .get_mut(&stream_id)
                    .filter(|pending| pending.control_plane_id == control_plane_id)
                else {
                    return;
                };
                pending.status = status;
                pending.headers = headers;
            }
            ThctlInstanceControlMessage::StreamEnd { .. } => {
                if let Some(pending) = self.take_pending(control_plane_id, stream_id).await {
                    complete_http(pending);
                }
            }
            ThctlInstanceControlMessage::StreamError { error, .. } => {
                if let Some(pending) = self.take_pending(control_plane_id, stream_id).await {
                    let _ = pending.respond.send(Err(control_error(error)));
                } else {
                    self.close_remote_web_socket(control_plane_id, stream_id, 1011, error.message)
                        .await;
                }
            }
            ThctlInstanceControlMessage::StreamClose { code, reason, .. } => {
                if let Some(pending) = self.take_pending(control_plane_id, stream_id).await {
                    let _ = pending.respond.send(Err(stream_error(
                        "THCTL_INSTANCE_STREAM_CLOSED",
                        &reason,
                        409,
                    )));
                } else {
                    self.close_remote_web_socket(control_plane_id, stream_id, code, reason)
                        .await;
                }
            }
            ThctlInstanceControlMessage::StreamCancel { reason, .. } => {
                let reason =
                    reason.unwrap_or_else(|| "The managed thctl stream was cancelled.".into());
                if let Some(pending) = self.take_pending(control_plane_id, stream_id).await {
                    let _ = pending.respond.send(Err(stream_error(
                        "THCTL_INSTANCE_STREAM_CANCELLED",
                        &reason,
                        499,
                    )));
                } else {
                    self.close_remote_web_socket(control_plane_id, stream_id, 1000, reason)
                        .await;
                }
            }
            _ => {}
        }
    }

    async fn close_remote_web_socket(
        &self,
        control_plane_id: &str,
        stream_id: u32,
        code: u16,
        reason: String,
    ) {
        let mut state = self.state.lock().await;
        if state
            .web_sockets
            .get(&stream_id)
            .is_some_and(|stream| stream.control_plane_id == control_plane_id)
        {
            if let Some(stream) = state.web_sockets.remove(&stream_id) {
                stream.close.send_replace(Some((code, reason)));
            }
        }
    }

    pub async fn receive_data_frame(&self, control_plane_id: &str, raw: &[u8]) {
        let Ok(frame) = decode_thctl_instance_stream_data_frame(raw) else {
            return;
        };
        let mut state = self.state.lock().await;
        let Some(pending) = state
            .pending_http
            .get_mut(&frame.stream_id)
            .filter(|pending| pending.control_plane_id == control_plane_id)
        else {
            return;
        };
        if pending.chunks.len() + frame.data.len() > THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES {
            if let Some(pending) = state.pending_http.remove(&frame.stream_id) {
                let _ = pending.respond.send(Err(stream_error(
                    "THCTL_INSTANCE_RESPONSE_TOO_LARGE",
                    "The managed thctl response body is too large.",
                    413,
                )));
            }
        } else {
            pending.chunks.extend_from_slice(&frame.data);
        }
    }

    pub async fn channel_closed(&self, control_plane_id: &str, close_code: u16) {
        let (pending, web_sockets) = {
            let mut state = self.state.lock().await;
            let request_ids = state
                .pending_http
                .iter()
                .filter(|(_, pending)| pending.control_plane_id == control_plane_id)
                .map(|(stream_id, _)| *stream_id)
                .collect::<Vec<_>>();
            let pending = request_ids
                .into_iter()
                .filter_map(|stream_id| state.pending_http.remove(&stream_id))
                .collect::<Vec<_>>();
            let stream_ids = state
                .web_sockets
                .iter()
                .filter(|(_, stream)| stream.control_plane_id == control_plane_id)
                .map(|(stream_id, _)| *stream_id)
                .collect::<Vec<_>>();
            let web_sockets = stream_ids
                .into_iter()
                .filter_map(|stream_id| state.web_sockets.remove(&stream_id))
                .collect::<Vec<_>>();
            (pending, web_sockets)
        };
        let error = ThctlConnectionError::new(
            "THCTL_CONNECTION_DISCONNECTED",
            "The selected Control Plane connection disconnected; the request was not replayed.",
            409,
        )
        .with_details(json!({ "controlPlaneId": control_plane_id }));
        for pending in pending {
            let _ = pending.respond.send(Err(error.clone()));
        }
        for stream in web_sockets {
            stream
                .close
                .send_replace(Some((close_code, error.message.clone())));
        }
    }

    pub async fn close(&self) {
        let (pending, web_sockets) = {
            let mut state = self.state.lock().await;
            (
                std::mem::take(&mut state.pending_http),
                std::mem::take(&mut state.web_sockets),
            )
        };
        let error = ThctlConnectionError::new(
            "THCTL_CONNECTION_DISCONNECTED",
            "The controlled instance is shutting down.",
            409,
        );
        for pending in pending.into_values() {
            let _ = pending.respond.send(Err(error.clone()));
        }
        for stream in web_sockets.into_values() {
            stream
                .close
                .send_replace(Some((1001, error.message.clone())));
        }
    }

    async fn take_pending(&self, control_plane_id: &str, stream_id: u32) -> Option<PendingHttp> {
        let mut state = self.state.lock().await;
        let matches = state
            .pending_http
            .get(&stream_id)
            .is_some_and(|pending| pending.control_plane_id == control_plane_id);
        matches
            .then(|| state.pending_http.remove(&stream_id))
            .flatten()
    }

    fn connection(&self, control_plane_id: &str) -> Option<ThctlAuthorizedConnection> {
        (self.connections)()
            .into_iter()
            .find(|connection| connection.control_plane_id == control_plane_id)
    }

    fn select_connection(
        &self,
        control_plane_id: Option<&str>,
    ) -> Result<ThctlAuthorizedConnection, ThctlConnectionError> {
        let available = (self.connections)()
            .into_iter()
            .filter(|connection| {
                connection.state == ThctlInstanceConnectionState::Connected
                    && connection.sender.is_some()
            })
            .collect::<Vec<_>>();
        if let Some(control_plane_id) = control_plane_id {
            if let Some(selected) = available
                .iter()
                .find(|connection| connection.control_plane_id == control_plane_id)
            {
                return Ok(selected.clone());
            }
            return Err(ThctlConnectionError::new(
                "THCTL_CONNECTION_UNAVAILABLE",
                format!("Control Plane {control_plane_id} is not connected to this instance."),
                409,
            )
            .with_details(json!({ "controlPlaneId": control_plane_id })));
        }
        if let Some(default_control_plane_id) = (self.default_control_plane_id)() {
            if let Some(selected) = available
                .iter()
                .find(|connection| connection.control_plane_id == default_control_plane_id)
            {
                return Ok(selected.clone());
            }
            return Err(ThctlConnectionError::new(
                "THCTL_CONNECTION_DEFAULT_UNAVAILABLE",
                format!(
                    "The default Control Plane {default_control_plane_id} is not connected to this instance. Reconnect it or choose another default Control Plane; ordinary thctl commands do not fall back to another connection."
                ),
                409,
            )
            .with_details(json!({
                "controlPlaneId": default_control_plane_id,
                "available": available
                    .iter()
                    .map(|connection| json!({
                        "controlPlaneId": connection.control_plane_id,
                        "displayName": connection.display_name,
                    }))
                    .collect::<Vec<_>>(),
            })));
        }
        match available.len() {
            1 => Ok(available[0].clone()),
            0 => Err(ThctlConnectionError::new(
                "THCTL_CONNECTION_REQUIRED",
                "No approved Control Plane connection is ready. Call thctl_instance_connection before running thctl commands.",
                409,
            )),
            _ => Err(ThctlConnectionError::new(
                "THCTL_CONNECTION_SELECTION_REQUIRED",
                "Multiple Control Plane connections are available; choose a default Control Plane in the instance connection panel, or set TASK_HANDOFF_THCTL_CONTROL_PLANE_ID.",
                409,
            )
            .with_details(json!({
                "available": available
                    .iter()
                    .map(|connection| json!({
                        "controlPlaneId": connection.control_plane_id,
                        "displayName": connection.display_name,
                    }))
                    .collect::<Vec<_>>(),
            }))),
        }
    }
}

fn allocate_stream_id(state: &mut BrokerState) -> Result<u32, ThctlConnectionError> {
    if state.pending_http.len() + state.web_sockets.len() >= MAX_PENDING_REQUESTS {
        return Err(ThctlConnectionError::new(
            "THCTL_INSTANCE_STREAM_LIMIT",
            "Too many managed thctl streams are active.",
            429,
        ));
    }
    for _ in 0..THCTL_INSTANCE_STREAM_MAX_STREAMS {
        let stream_id = state.next_stream_id.max(1);
        state.next_stream_id = if stream_id >= u32::MAX {
            1
        } else {
            stream_id + 1
        };
        if !state.pending_http.contains_key(&stream_id)
            && !state.web_sockets.contains_key(&stream_id)
        {
            return Ok(stream_id);
        }
    }
    Err(ThctlConnectionError::new(
        "THCTL_INSTANCE_STREAM_LIMIT",
        "Too many managed thctl streams are active.",
        429,
    ))
}

fn send_control(
    sender: &mpsc::Sender<ThctlInstanceChannelFrame>,
    frame: ThctlInstanceControlMessage,
) -> Result<(), ThctlConnectionError> {
    sender
        .try_send(ThctlInstanceChannelFrame::Control(frame))
        .map_err(|_| channel_unavailable())
}

fn send_data_chunks(
    sender: &mpsc::Sender<ThctlInstanceChannelFrame>,
    stream_id: u32,
    data: &[u8],
    binary: bool,
) -> Result<(), ThctlConnectionError> {
    if data.is_empty() {
        return Ok(());
    }
    for (index, part) in data
        .chunks(THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES)
        .enumerate()
    {
        let more = (index + 1) * THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES < data.len();
        let encoded = encode_thctl_instance_stream_data_frame(&ThctlInstanceStreamDataFrame {
            stream_id,
            data: part.to_vec(),
            binary,
            more,
        })
        .map_err(|error| {
            ThctlConnectionError::new(
                "THCTL_INSTANCE_STREAM_FRAME_INVALID",
                error.to_string(),
                400,
            )
        })?;
        sender
            .try_send(ThctlInstanceChannelFrame::Binary(encoded))
            .map_err(|_| channel_unavailable())?;
    }
    Ok(())
}

fn complete_http(pending: PendingHttp) {
    let (Some(status), Some(headers)) = (pending.status, pending.headers) else {
        let _ = pending.respond.send(Err(stream_error(
            "THCTL_INSTANCE_STREAM_PROTOCOL_ERROR",
            "The Control Plane ended the managed thctl stream before response headers.",
            502,
        )));
        return;
    };
    let _ = pending.respond.send(Ok(ThctlInstanceBrokerHttpResponse {
        status,
        headers,
        body_base64: STANDARD.encode(pending.chunks),
    }));
}

fn stream_error(code: &str, message: &str, status_code: u16) -> ThctlConnectionError {
    ThctlConnectionError::new(code, message, status_code)
}

fn control_error(error: ThctlInstanceControlError) -> ThctlConnectionError {
    let mut converted = ThctlConnectionError::new(error.code, error.message, 500);
    if let Some(details) = error.details {
        converted = converted.with_details(details);
    }
    converted
}

fn channel_unavailable() -> ThctlConnectionError {
    ThctlConnectionError::new(
        "THCTL_CONNECTION_CHANNEL_UNAVAILABLE",
        "The Control Plane connection channel is not open.",
        409,
    )
}

fn validate_broker_request(
    request: &ThctlInstanceBrokerHttpRequest,
) -> Result<(), ThctlConnectionError> {
    const METHODS: &[&str] = &["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];
    if !METHODS.contains(&request.method.as_str()) {
        return Err(invalid_request(
            "The managed thctl request method is invalid.",
        ));
    }
    if !request.path.starts_with("/api/") || request.path.len() > MAX_HTTP_PATH_BYTES {
        return Err(invalid_request(
            "The managed thctl request path is invalid.",
        ));
    }
    validate_headers(&request.headers)?;
    if request
        .body_base64
        .as_ref()
        .is_some_and(|body| body.len() > MAX_HTTP_BODY_BASE64_BYTES)
    {
        return Err(ThctlConnectionError::new(
            "THCTL_INSTANCE_REQUEST_INVALID",
            "The managed thctl request body is too large.",
            413,
        ));
    }
    Ok(())
}

fn validate_headers(headers: &ThctlInstanceHttpHeaders) -> Result<(), ThctlConnectionError> {
    if headers.len() > MAX_HTTP_HEADERS {
        return Err(invalid_request("Too many HTTP headers."));
    }
    if headers
        .values()
        .any(|value| value.len() > MAX_HTTP_HEADER_VALUE_BYTES)
    {
        return Err(invalid_request("An HTTP header value is too large."));
    }
    Ok(())
}

fn clean_headers(headers: &ThctlInstanceHttpHeaders) -> ThctlInstanceHttpHeaders {
    const BLOCKED: &[&str] = &[
        "authorization",
        "cookie",
        "host",
        "connection",
        "upgrade",
        "content-length",
        "keep-alive",
        "transfer-encoding",
        "proxy-authorization",
        "proxy-connection",
        "sec-websocket-key",
        "sec-websocket-version",
        "sec-websocket-protocol",
        "x-task-handoff-control-plane-id",
        "x-task-handoff-user-id",
    ];
    headers
        .iter()
        .filter(|(name, _)| !BLOCKED.contains(&name.to_ascii_lowercase().as_str()))
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect()
}

fn normalized_target_path(path: &str) -> Option<String> {
    if path.len() > MAX_HTTP_PATH_BYTES || path.contains('\\') || path.starts_with("//") {
        return None;
    }
    if Url::parse(path).is_ok() {
        return None;
    }
    let url = Url::parse(&format!("http://instance.local{path}")).ok()?;
    if url.origin().ascii_serialization() != "http://instance.local"
        || !url.path().starts_with("/api/")
    {
        return None;
    }
    Some(format!(
        "{}{}",
        url.path(),
        if url.query().is_some() {
            format!("?{}", url.query()?)
        } else {
            String::new()
        }
    ))
}

fn web_socket_target_allowed(pathname: &str) -> bool {
    pathname == "/api/events" || is_shell_target(pathname)
}

fn is_shell_target(pathname: &str) -> bool {
    let parts = pathname
        .trim_start_matches('/')
        .split('/')
        .collect::<Vec<_>>();
    parts.len() == 4
        && parts[0] == "api"
        && parts[1] == "controlled-instances"
        && !parts[2].is_empty()
        && parts[3] == "shell"
}

fn invalid_request(message: &str) -> ThctlConnectionError {
    ThctlConnectionError::new("THCTL_INSTANCE_REQUEST_INVALID", message, 400)
}

fn constant_time_eq(expected: &str, actual: &str) -> bool {
    bool::from(expected.as_bytes().ct_eq(actual.as_bytes()))
}

fn random_credential() -> String {
    let mut bytes = [0_u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::sync::Mutex;
    use tokio::sync::mpsc;

    fn connection(
        control_plane_id: &str,
        sender: mpsc::Sender<ThctlInstanceChannelFrame>,
    ) -> ThctlAuthorizedConnection {
        ThctlAuthorizedConnection {
            control_plane_id: control_plane_id.to_string(),
            display_name: format!("{control_plane_id} display"),
            authorization_revision: 1,
            expires_at: None,
            state: ThctlInstanceConnectionState::Connected,
            channel_id: Some(1),
            sender: Some(sender),
        }
    }

    fn request(method: &str, control_plane_id: Option<&str>) -> ThctlInstanceBrokerHttpRequest {
        ThctlInstanceBrokerHttpRequest {
            method: method.to_string(),
            path: "/api/controlled-instances".to_string(),
            headers: Default::default(),
            body_base64: None,
            control_plane_id: control_plane_id.map(ToString::to_string),
            write_confirmed: None,
        }
    }

    struct Harness {
        broker: ThctlInstanceHttpBroker,
        receiver: mpsc::Receiver<ThctlInstanceChannelFrame>,
        connections: Arc<Mutex<Vec<ThctlAuthorizedConnection>>>,
    }

    fn harness() -> Harness {
        let (sender, receiver) = mpsc::channel(64);
        let connections = Arc::new(Mutex::new(vec![connection("cp_a", sender)]));
        let source = connections.clone();
        let broker = ThctlInstanceHttpBroker::with_options(
            Arc::new(move || source.lock().unwrap().clone()),
            "instance-secret",
            Duration::from_secs(2),
        );
        Harness {
            broker,
            receiver,
            connections,
        }
    }

    async fn next_control(
        receiver: &mut mpsc::Receiver<ThctlInstanceChannelFrame>,
    ) -> ThctlInstanceControlMessage {
        match receiver.recv().await.expect("channel frame") {
            ThctlInstanceChannelFrame::Control(frame) => frame,
            ThctlInstanceChannelFrame::Binary(_) => panic!("expected a control frame"),
        }
    }

    async fn next_data(
        receiver: &mut mpsc::Receiver<ThctlInstanceChannelFrame>,
    ) -> ThctlInstanceStreamDataFrame {
        loop {
            match receiver.recv().await.expect("channel frame") {
                ThctlInstanceChannelFrame::Binary(frame) => {
                    return decode_thctl_instance_stream_data_frame(&frame).expect("data frame");
                }
                ThctlInstanceChannelFrame::Control(frame) => panic!("expected data, got {frame:?}"),
            }
        }
    }

    #[tokio::test]
    async fn forwards_http_as_fragmented_logical_stream_with_binary_response() {
        let mut harness = harness();
        let broker = Arc::new(harness.broker);
        let body = vec![7_u8; THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES + 3];
        let mut input = request("GET", None);
        input.body_base64 = Some(STANDARD.encode(&body));
        let task = tokio::spawn({
            let broker = broker.clone();
            async move { broker.forward_http("instance-secret", input).await }
        });
        let open = next_control(&mut harness.receiver).await;
        let ThctlInstanceControlMessage::StreamOpen {
            stream_id, kind, ..
        } = open
        else {
            panic!("expected stream-open");
        };
        assert_eq!(kind, ThctlInstanceStreamKind::Http);
        let first = next_data(&mut harness.receiver).await;
        assert_eq!(first.data.len(), THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES);
        assert!(first.binary && first.more);
        let second = next_data(&mut harness.receiver).await;
        assert_eq!(second.data, vec![7_u8; 3]);
        assert!(!second.more);
        assert!(matches!(
            next_control(&mut harness.receiver).await,
            ThctlInstanceControlMessage::StreamEnd { .. }
        ));

        broker
            .receive_control_frame(
                "cp_a",
                ThctlInstanceControlMessage::StreamOpened {
                    stream_id,
                    kind: ThctlInstanceStreamKind::Http,
                    status: Some(200),
                    headers: Some(Default::default()),
                    protocols: None,
                },
            )
            .await;
        broker
            .receive_data_frame(
                "cp_a",
                &encode_thctl_instance_stream_data_frame(&ThctlInstanceStreamDataFrame {
                    stream_id,
                    data: vec![0, 255, 10],
                    binary: true,
                    more: false,
                })
                .expect("encode response"),
            )
            .await;
        broker
            .receive_control_frame("cp_a", ThctlInstanceControlMessage::stream_end(stream_id))
            .await;
        let response = task.await.expect("task").expect("response");
        assert_eq!(response.status, 200);
        assert_eq!(
            STANDARD.decode(response.body_base64).unwrap(),
            vec![0, 255, 10]
        );
    }

    #[tokio::test]
    async fn rejects_an_invalid_credential_without_opening_a_stream() {
        let mut harness = harness();
        let error = harness
            .broker
            .forward_http("wrong", request("GET", None))
            .await
            .expect_err("invalid credential");
        assert_eq!(error.code, "THCTL_INSTANCE_CREDENTIAL_INVALID");
        assert_eq!(error.status_code, 403);
        assert!(harness.receiver.try_recv().is_err());
    }

    #[tokio::test]
    async fn requires_write_confirmation_for_mutating_http_and_shell_streams() {
        let harness = harness();
        let error = harness
            .broker
            .forward_http("instance-secret", request("POST", None))
            .await
            .expect_err("write confirmation");
        assert_eq!(error.code, "THCTL_INSTANCE_WRITE_CONFIRMATION_REQUIRED");
        let error = harness
            .broker
            .begin_web_socket(
                "instance-secret",
                "/api/controlled-instances/instance_one/shell",
                vec!["task-handoff.instance-shell.2026-10-31".to_string()],
                None,
                false,
            )
            .await
            .expect_err("shell confirmation");
        assert_eq!(error.code, "THCTL_INSTANCE_WRITE_CONFIRMATION_REQUIRED");
    }

    #[tokio::test]
    async fn selects_the_only_connection_and_requires_a_target_for_multiple_connections() {
        let harness = harness();
        let error = harness
            .broker
            .select_connection(None)
            .map(|_| ())
            .expect("single connection");
        assert_eq!(error, ());

        let (sender_a, _receiver_a) = mpsc::channel(8);
        let (sender_b, _receiver_b) = mpsc::channel(8);
        let connections = vec![connection("cp_a", sender_a), connection("cp_b", sender_b)];
        let broker = ThctlInstanceHttpBroker::with_options(
            Arc::new(move || connections.clone()),
            "instance-secret",
            Duration::from_secs(2),
        );
        let error = broker
            .forward_http("instance-secret", request("GET", None))
            .await
            .expect_err("selection required");
        assert_eq!(error.code, "THCTL_CONNECTION_SELECTION_REQUIRED");
        assert_eq!(error.details["available"].as_array().map(Vec::len), Some(2));
    }

    #[test]
    fn default_control_plane_is_used_unless_explicitly_overridden() {
        let (sender_a, _receiver_a) = mpsc::channel(8);
        let (sender_b, _receiver_b) = mpsc::channel(8);
        let connections = vec![connection("cp_a", sender_a), connection("cp_b", sender_b)];
        let broker = ThctlInstanceHttpBroker::with_options(
            Arc::new(move || connections.clone()),
            "instance-secret",
            Duration::from_secs(2),
        )
        .with_default_control_plane(Arc::new(|| Some("cp_b".to_string())));

        assert_eq!(
            broker
                .select_connection(None)
                .expect("default connection")
                .control_plane_id,
            "cp_b"
        );
        assert_eq!(
            broker
                .select_connection(Some("cp_a"))
                .expect("explicit connection")
                .control_plane_id,
            "cp_a"
        );
    }

    #[test]
    fn unavailable_default_connection_does_not_fall_back() {
        let (sender_b, _receiver_b) = mpsc::channel(8);
        let (sender_c, _receiver_c) = mpsc::channel(8);
        let connections = vec![connection("cp_b", sender_b), connection("cp_c", sender_c)];
        let broker = ThctlInstanceHttpBroker::with_options(
            Arc::new(move || connections.clone()),
            "instance-secret",
            Duration::from_secs(2),
        )
        .with_default_control_plane(Arc::new(|| Some("cp_a".to_string())));

        let error = broker
            .select_connection(None)
            .expect_err("default connection is unavailable");
        assert_eq!(error.code, "THCTL_CONNECTION_DEFAULT_UNAVAILABLE");
        assert_eq!(error.details["controlPlaneId"], "cp_a");
        assert_eq!(error.details["available"].as_array().map(Vec::len), Some(2));
    }

    #[tokio::test]
    async fn foreign_control_planes_cannot_answer_or_cancel_a_stream() {
        let mut harness = harness();
        let broker = Arc::new(harness.broker);
        let task = tokio::spawn({
            let broker = broker.clone();
            async move {
                broker
                    .forward_http("instance-secret", request("GET", None))
                    .await
            }
        });
        let open = next_control(&mut harness.receiver).await;
        let Some(stream_id) = open.stream_id() else {
            panic!("expected stream id");
        };
        broker
            .receive_control_frame(
                "cp_other",
                ThctlInstanceControlMessage::stream_end(stream_id),
            )
            .await;
        assert!(!task.is_finished());
        broker
            .receive_control_frame(
                "cp_a",
                ThctlInstanceControlMessage::StreamOpened {
                    stream_id,
                    kind: ThctlInstanceStreamKind::Http,
                    status: Some(204),
                    headers: Some(Default::default()),
                    protocols: None,
                },
            )
            .await;
        broker
            .receive_control_frame("cp_a", ThctlInstanceControlMessage::stream_end(stream_id))
            .await;
        assert_eq!(task.await.expect("task").expect("response").status, 204);
    }

    #[tokio::test]
    async fn a_disconnect_rejects_once_and_never_replays() {
        let mut harness = harness();
        let broker = Arc::new(harness.broker);
        let task = tokio::spawn({
            let broker = broker.clone();
            async move {
                broker
                    .forward_http("instance-secret", request("GET", None))
                    .await
            }
        });
        let _ = next_control(&mut harness.receiver).await;
        while harness.receiver.try_recv().is_ok() {}
        broker.channel_closed("cp_a", 1011).await;
        let error = task.await.expect("task").expect_err("disconnect");
        assert_eq!(error.code, "THCTL_CONNECTION_DISCONNECTED");
        assert!(harness.receiver.try_recv().is_err());
    }

    #[tokio::test]
    async fn independent_websocket_waits_for_the_selected_control_plane_and_cancels_on_disconnect()
    {
        let mut harness = harness();
        let mut bridge = harness
            .broker
            .begin_web_socket("instance-secret", "/api/events", Vec::new(), None, false)
            .await
            .expect("websocket");
        let frame = next_control(&mut harness.receiver).await;
        assert!(
            matches!(frame, ThctlInstanceControlMessage::StreamOpen { attachment_id: Some(id), .. } if id.len() == 43)
        );
        harness
            .broker
            .receive_control_frame(
                "cp_other",
                ThctlInstanceControlMessage::stream_close(bridge.stream_id, 1008, "not yours"),
            )
            .await;
        assert!(!bridge.close.has_changed().unwrap());
        harness.broker.channel_closed("cp_a", 1011).await;
        assert!(bridge.close.changed().await.is_ok());
        assert_eq!(
            bridge.close.borrow().as_ref().map(|close| close.0),
            Some(1011)
        );
        assert!(bridge.attached.await.is_err());
    }

    #[tokio::test]
    async fn enforces_the_concurrent_stream_limit() {
        let mut harness = harness();
        let broker = Arc::new(harness.broker);
        let mut bridges = Vec::new();
        for _ in 0..THCTL_INSTANCE_STREAM_MAX_STREAMS {
            bridges.push(
                broker
                    .begin_web_socket("instance-secret", "/api/events", Vec::new(), None, false)
                    .await
                    .expect("stream"),
            );
            let _ = next_control(&mut harness.receiver).await;
        }
        let error = broker
            .begin_web_socket("instance-secret", "/api/events", Vec::new(), None, false)
            .await
            .expect_err("stream limit");
        assert_eq!(error.code, "THCTL_INSTANCE_STREAM_LIMIT");
        drop(bridges);
    }

    #[tokio::test]
    async fn closing_rejects_pending_http_and_websocket_streams() {
        let mut harness = harness();
        let broker = Arc::new(harness.broker);
        let task = tokio::spawn({
            let broker = broker.clone();
            async move {
                broker
                    .forward_http("instance-secret", request("GET", None))
                    .await
            }
        });
        let _ = next_control(&mut harness.receiver).await;
        let mut bridge = broker
            .begin_web_socket("instance-secret", "/api/events", Vec::new(), None, false)
            .await
            .expect("websocket");
        let _ = next_control(&mut harness.receiver).await;
        broker.close().await;
        assert_eq!(
            task.await.expect("task").expect_err("closed").code,
            "THCTL_CONNECTION_DISCONNECTED"
        );
        assert!(bridge.close.changed().await.is_ok());
        assert_eq!(
            bridge.close.borrow().as_ref().map(|close| close.0),
            Some(1001)
        );
        assert_eq!(harness.connections.lock().unwrap().len(), 1);
    }

    #[test]
    fn environment_exposes_the_broker_endpoint_and_credential() {
        let harness = harness();
        let environment = harness.broker.environment("http://127.0.0.1:4321");
        assert_eq!(
            environment.get(THCTL_INSTANCE_CLI_ENDPOINT_ENV),
            Some(&"http://127.0.0.1:4321".to_string())
        );
        assert_eq!(
            environment.get(THCTL_INSTANCE_CLI_CREDENTIAL_ENV),
            Some(&"instance-secret".to_string())
        );
    }

    #[test]
    fn unexpected_errors_keep_control_plane_details() {
        let converted = control_error(
            ThctlInstanceControlError::new("THCTL_INSTANCE_ROUTE_FORBIDDEN", "Forbidden")
                .with_details(Value::String("detail".to_string())),
        );
        assert_eq!(converted.code, "THCTL_INSTANCE_ROUTE_FORBIDDEN");
        assert_eq!(converted.details, Value::String("detail".to_string()));
    }
}

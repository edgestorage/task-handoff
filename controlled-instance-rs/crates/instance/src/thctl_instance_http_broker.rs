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
use std::{
    collections::{BTreeMap, VecDeque},
    sync::Arc,
    time::Duration,
};
use subtle::ConstantTimeEq;
use tokio::sync::{mpsc, oneshot};
use url::Url;

use crate::thctl_instance_connections::{ThctlAuthorizedConnection, ThctlConnectionError};

const DEFAULT_HTTP_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_PENDING_REQUESTS: usize = THCTL_INSTANCE_STREAM_MAX_STREAMS;
const MAX_HTTP_HEADERS: usize = 64;
const MAX_HTTP_HEADER_VALUE_BYTES: usize = 8_192;
const MAX_HTTP_PATH_BYTES: usize = 4_096;
const MAX_HTTP_BODY_BASE64_BYTES: usize = 24 * 1024 * 1024;
const MAX_WS_EVENTS: usize = 256;
const MAX_WS_PENDING_FRAMES: usize = 256;
const MAX_WS_PENDING_BYTES: usize = 4 * 1024 * 1024;
const WS_PAUSE_AT_CAPACITY: usize = 64;
const WS_RESUME_AT_CAPACITY: usize = 192;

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
    sender: mpsc::Sender<ThctlInstanceChannelFrame>,
    events: mpsc::Sender<ThctlWebSocketEvent>,
    opened: bool,
    paused: bool,
    pause_sent: bool,
    pending: VecDeque<(Vec<u8>, bool)>,
    pending_bytes: usize,
    incoming: Vec<u8>,
    incoming_binary: bool,
}

#[derive(Default)]
struct BrokerState {
    next_stream_id: u32,
    pending_http: BTreeMap<u32, PendingHttp>,
    web_sockets: BTreeMap<u32, WebSocketStream>,
}

#[derive(Debug)]
pub enum ThctlWebSocketEvent {
    Opened,
    Message { data: Vec<u8>, binary: bool },
    Pause,
    Resume,
    Close { code: u16, reason: String },
    Failed { code: u16, reason: String },
}

#[derive(Debug)]
pub struct ThctlWebSocketBridge {
    pub stream_id: u32,
    pub control_plane_id: String,
    pub events: mpsc::Receiver<ThctlWebSocketEvent>,
}

/// Instance-local bridge for ordinary `thctl` HTTP and WebSocket commands. The
/// credential is ambient to the controlled instance, while every stream still
/// requires a live Control Plane connection approved by the user. The Control
/// Plane re-checks each logical stream against the current approver.
pub struct ThctlInstanceHttpBroker {
    connections: Arc<dyn Fn() -> Vec<ThctlAuthorizedConnection> + Send + Sync>,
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
            credential: credential.into(),
            http_timeout,
            state: tokio::sync::Mutex::new(BrokerState {
                next_stream_id: 1,
                ..BrokerState::default()
            }),
        }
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
        let (events, event_rx) = mpsc::channel(MAX_WS_EVENTS);
        let stream_id = {
            let mut state = self.state.lock().await;
            let stream_id = allocate_stream_id(&mut state)?;
            state.web_sockets.insert(
                stream_id,
                WebSocketStream {
                    control_plane_id: connection.control_plane_id.clone(),
                    sender: sender.clone(),
                    events,
                    opened: false,
                    paused: false,
                    pause_sent: false,
                    pending: VecDeque::new(),
                    pending_bytes: 0,
                    incoming: Vec::new(),
                    incoming_binary: false,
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
            ),
        ) {
            self.state.lock().await.web_sockets.remove(&stream_id);
            return Err(error);
        }
        Ok(ThctlWebSocketBridge {
            stream_id,
            control_plane_id: connection.control_plane_id,
            events: event_rx,
        })
    }

    pub async fn send_web_socket_message(
        &self,
        stream_id: u32,
        control_plane_id: &str,
        data: &[u8],
        binary: bool,
    ) -> Result<(), ThctlConnectionError> {
        if data.len() > THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES {
            return Err(ThctlConnectionError::new(
                "THCTL_INSTANCE_MESSAGE_TOO_LARGE",
                "The local WebSocket message is too large.",
                413,
            ));
        }
        let mut state = self.state.lock().await;
        let Some(stream) = state
            .web_sockets
            .get_mut(&stream_id)
            .filter(|stream| stream.control_plane_id == control_plane_id)
        else {
            return Err(channel_unavailable());
        };
        if !stream.opened || stream.paused {
            if stream.pending.len() >= MAX_WS_PENDING_FRAMES
                || stream.pending_bytes + data.len() > MAX_WS_PENDING_BYTES
            {
                return Err(ThctlConnectionError::new(
                    "THCTL_INSTANCE_BACKPRESSURE_LIMIT",
                    "The local WebSocket producer exceeded the queued message limit.",
                    429,
                ));
            }
            stream.pending_bytes += data.len();
            stream.pending.push_back((data.to_vec(), binary));
            return Ok(());
        }
        send_data_chunks(&stream.sender, stream_id, data, binary)
    }

    pub async fn close_web_socket(
        &self,
        stream_id: u32,
        control_plane_id: &str,
        code: u16,
        reason: &str,
    ) {
        let removed = {
            let mut state = self.state.lock().await;
            state
                .web_sockets
                .get(&stream_id)
                .is_some_and(|stream| stream.control_plane_id == control_plane_id)
                .then(|| state.web_sockets.remove(&stream_id))
                .flatten()
        };
        if removed.is_none() {
            return;
        }
        if let Some(sender) = self
            .connection(control_plane_id)
            .and_then(|connection| connection.sender)
        {
            let _ = send_control(
                &sender,
                ThctlInstanceControlMessage::stream_close(
                    stream_id,
                    normalized_close_code(code),
                    truncate_close_reason(reason),
                ),
            );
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
            ThctlInstanceControlMessage::StreamOpened { .. } => {
                let flushed = {
                    let mut state = self.state.lock().await;
                    state
                        .web_sockets
                        .get_mut(&stream_id)
                        .filter(|stream| stream.control_plane_id == control_plane_id)
                        .map(|stream| {
                            stream.opened = true;
                            flush_web_socket_pending(stream_id, stream)
                        })
                        .unwrap_or(Ok(()))
                };
                if let Err(error) = flushed {
                    self.push_web_socket_event(
                        control_plane_id,
                        stream_id,
                        ThctlWebSocketEvent::Failed {
                            code: 1011,
                            reason: error.message,
                        },
                    )
                    .await;
                    return;
                }
                self.push_web_socket_event(
                    control_plane_id,
                    stream_id,
                    ThctlWebSocketEvent::Opened,
                )
                .await;
            }
            ThctlInstanceControlMessage::StreamEnd { .. } => {
                let pending = self.take_pending(control_plane_id, stream_id).await;
                if let Some(pending) = pending {
                    complete_http(pending);
                } else {
                    self.push_web_socket_event(
                        control_plane_id,
                        stream_id,
                        ThctlWebSocketEvent::Close {
                            code: 1000,
                            reason: String::new(),
                        },
                    )
                    .await;
                }
            }
            ThctlInstanceControlMessage::StreamClose { code, reason, .. } => {
                if let Some(pending) = self.take_pending(control_plane_id, stream_id).await {
                    let _ = pending.respond.send(Err(stream_error(
                        "THCTL_INSTANCE_STREAM_CLOSED",
                        if reason.is_empty() {
                            "The Control Plane closed the managed thctl stream."
                        } else {
                            &reason
                        },
                        409,
                    )));
                } else {
                    self.push_web_socket_event(
                        control_plane_id,
                        stream_id,
                        ThctlWebSocketEvent::Close { code, reason },
                    )
                    .await;
                }
            }
            ThctlInstanceControlMessage::StreamCancel { reason, .. } => {
                if let Some(pending) = self.take_pending(control_plane_id, stream_id).await {
                    let _ = pending.respond.send(Err(stream_error(
                        "THCTL_INSTANCE_STREAM_CANCELLED",
                        reason
                            .as_deref()
                            .unwrap_or("The managed thctl stream was cancelled."),
                        499,
                    )));
                } else {
                    self.push_web_socket_event(
                        control_plane_id,
                        stream_id,
                        ThctlWebSocketEvent::Close {
                            code: 1000,
                            reason: reason.unwrap_or_else(|| {
                                "The Control Plane cancelled the WebSocket stream.".to_string()
                            }),
                        },
                    )
                    .await;
                }
            }
            ThctlInstanceControlMessage::StreamError { error, .. } => {
                if let Some(pending) = self.take_pending(control_plane_id, stream_id).await {
                    let _ = pending.respond.send(Err(control_error(error)));
                } else {
                    self.push_web_socket_event(
                        control_plane_id,
                        stream_id,
                        ThctlWebSocketEvent::Failed {
                            code: 1011,
                            reason: error.message,
                        },
                    )
                    .await;
                }
            }
            ThctlInstanceControlMessage::StreamPause { .. } => {
                if let Some(stream) = self.state.lock().await.web_sockets.get_mut(&stream_id) {
                    if stream.control_plane_id == control_plane_id {
                        stream.paused = true;
                    }
                }
                self.push_web_socket_event(control_plane_id, stream_id, ThctlWebSocketEvent::Pause)
                    .await;
            }
            ThctlInstanceControlMessage::StreamResume { .. } => {
                let flushed = {
                    let mut state = self.state.lock().await;
                    state
                        .web_sockets
                        .get_mut(&stream_id)
                        .filter(|stream| stream.control_plane_id == control_plane_id)
                        .map(|stream| {
                            stream.paused = false;
                            flush_web_socket_pending(stream_id, stream)
                        })
                        .unwrap_or(Ok(()))
                };
                if let Err(error) = flushed {
                    self.push_web_socket_event(
                        control_plane_id,
                        stream_id,
                        ThctlWebSocketEvent::Failed {
                            code: 1011,
                            reason: error.message,
                        },
                    )
                    .await;
                    return;
                }
                self.push_web_socket_event(
                    control_plane_id,
                    stream_id,
                    ThctlWebSocketEvent::Resume,
                )
                .await;
            }
            _ => {}
        }
    }

    pub async fn receive_data_frame(&self, control_plane_id: &str, raw: &[u8]) {
        let Ok(frame) = decode_thctl_instance_stream_data_frame(raw) else {
            return;
        };
        let mut state = self.state.lock().await;
        if let Some(pending) = state
            .pending_http
            .get_mut(&frame.stream_id)
            .filter(|pending| pending.control_plane_id == control_plane_id)
        {
            if pending.chunks.len() + frame.data.len() > THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES {
                let pending = state
                    .pending_http
                    .remove(&frame.stream_id)
                    .expect("pending stream exists");
                let _ = pending.respond.send(Err(stream_error(
                    "THCTL_INSTANCE_RESPONSE_TOO_LARGE",
                    "The managed thctl response body is too large.",
                    413,
                )));
                return;
            }
            pending.chunks.extend_from_slice(&frame.data);
            return;
        }
        let Some(stream) = state
            .web_sockets
            .get_mut(&frame.stream_id)
            .filter(|stream| stream.control_plane_id == control_plane_id)
        else {
            return;
        };
        stream.incoming_binary |= frame.binary;
        stream.incoming.extend_from_slice(&frame.data);
        if stream.incoming.len() > THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES {
            let stream = state
                .web_sockets
                .remove(&frame.stream_id)
                .expect("web socket stream exists");
            let event = ThctlWebSocketEvent::Failed {
                code: 1013,
                reason: "The Control Plane response message is too large.".to_string(),
            };
            drop(state);
            let _ = stream.events.send(event).await;
            return;
        }
        if frame.more {
            return;
        }
        let data = std::mem::take(&mut stream.incoming);
        let binary = stream.incoming_binary;
        stream.incoming_binary = false;
        drop(state);
        self.push_web_socket_event(
            control_plane_id,
            frame.stream_id,
            ThctlWebSocketEvent::Message { data, binary },
        )
        .await;
    }

    pub async fn channel_closed(&self, control_plane_id: &str) {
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
            let _ = stream.events.try_send(ThctlWebSocketEvent::Failed {
                code: 1011,
                reason: error.message.clone(),
            });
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
            let _ = stream.events.try_send(ThctlWebSocketEvent::Close {
                code: 1001,
                reason: error.message.clone(),
            });
        }
    }

    pub async fn web_socket_event_drained(&self, control_plane_id: &str, stream_id: u32) {
        let removed = {
            let mut state = self.state.lock().await;
            let Some(stream) = state
                .web_sockets
                .get_mut(&stream_id)
                .filter(|stream| stream.control_plane_id == control_plane_id)
            else {
                return;
            };
            if !stream.pause_sent || stream.events.capacity() < WS_RESUME_AT_CAPACITY {
                return;
            }
            if send_control(
                &stream.sender,
                ThctlInstanceControlMessage::stream_resume(stream_id),
            )
            .is_ok()
            {
                stream.pause_sent = false;
                None
            } else {
                state.web_sockets.remove(&stream_id)
            }
        };
        if let Some(stream) = removed {
            let _ = stream.events.try_send(ThctlWebSocketEvent::Failed {
                code: 1011,
                reason: "The instance broker connection closed.".to_string(),
            });
        }
    }

    async fn push_web_socket_event(
        &self,
        control_plane_id: &str,
        stream_id: u32,
        event: ThctlWebSocketEvent,
    ) {
        let removed = {
            let mut state = self.state.lock().await;
            let Some(stream) = state
                .web_sockets
                .get_mut(&stream_id)
                .filter(|stream| stream.control_plane_id == control_plane_id)
            else {
                return;
            };
            let sender = stream.sender.clone();
            let mut remove = false;
            let mut slow_consumer = false;
            if !stream.pause_sent && stream.events.capacity() <= WS_PAUSE_AT_CAPACITY {
                stream.pause_sent = true;
                remove = send_control(
                    &stream.sender,
                    ThctlInstanceControlMessage::stream_pause(stream_id),
                )
                .is_err();
            }
            if !remove && stream.events.try_send(event).is_err() {
                remove = true;
                slow_consumer = true;
            }
            if remove {
                let removed = state.web_sockets.remove(&stream_id);
                if slow_consumer {
                    let _ = send_control(
                        &sender,
                        ThctlInstanceControlMessage::stream_close(
                            stream_id,
                            1013,
                            truncate_close_reason("The local WebSocket consumer is too slow."),
                        ),
                    );
                }
                removed
            } else {
                None
            }
        };
        if let Some(stream) = removed {
            let _ = stream.events.try_send(ThctlWebSocketEvent::Failed {
                code: 1013,
                reason: "The local WebSocket consumer is too slow.".to_string(),
            });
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
        match available.len() {
            1 => Ok(available[0].clone()),
            0 => Err(ThctlConnectionError::new(
                "THCTL_CONNECTION_REQUIRED",
                "No approved Control Plane connection is ready. Call thctl_instance_connection before running thctl commands.",
                409,
            )),
            _ => Err(ThctlConnectionError::new(
                "THCTL_CONNECTION_SELECTION_REQUIRED",
                "Multiple Control Plane connections are available; set TASK_HANDOFF_THCTL_CONTROL_PLANE_ID.",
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

fn flush_web_socket_pending(
    stream_id: u32,
    stream: &mut WebSocketStream,
) -> Result<(), ThctlConnectionError> {
    if !stream.opened || stream.paused {
        return Ok(());
    }
    let pending = std::mem::take(&mut stream.pending);
    stream.pending_bytes = 0;
    for (data, binary) in pending {
        send_data_chunks(&stream.sender, stream_id, &data, binary)?;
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

fn normalized_close_code(code: u16) -> u16 {
    if (1000..=4999).contains(&code) {
        code
    } else {
        1000
    }
}

fn truncate_close_reason(reason: &str) -> String {
    reason.chars().take(123).collect()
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
        broker.channel_closed("cp_a").await;
        let error = task.await.expect("task").expect_err("disconnect");
        assert_eq!(error.code, "THCTL_CONNECTION_DISCONNECTED");
        assert!(harness.receiver.try_recv().is_err());
    }

    #[tokio::test]
    async fn bridges_a_local_websocket_stream_with_text_binary_pause_and_close() {
        let mut harness = harness();
        let broker = Arc::new(harness.broker);
        let mut bridge = broker
            .begin_web_socket("instance-secret", "/api/events", Vec::new(), None, false)
            .await
            .expect("websocket bridge");
        let open = next_control(&mut harness.receiver).await;
        assert!(matches!(
            open,
            ThctlInstanceControlMessage::StreamOpen {
                kind: ThctlInstanceStreamKind::Websocket,
                ..
            }
        ));
        broker
            .receive_control_frame(
                "cp_a",
                ThctlInstanceControlMessage::StreamOpened {
                    stream_id: bridge.stream_id,
                    kind: ThctlInstanceStreamKind::Websocket,
                    status: None,
                    headers: None,
                    protocols: Some(Vec::new()),
                },
            )
            .await;
        assert!(matches!(
            bridge.events.recv().await,
            Some(ThctlWebSocketEvent::Opened)
        ));

        broker
            .receive_data_frame(
                "cp_a",
                &encode_thctl_instance_stream_data_frame(&ThctlInstanceStreamDataFrame {
                    stream_id: bridge.stream_id,
                    data: b"he".to_vec(),
                    binary: false,
                    more: true,
                })
                .unwrap(),
            )
            .await;
        broker
            .receive_data_frame(
                "cp_a",
                &encode_thctl_instance_stream_data_frame(&ThctlInstanceStreamDataFrame {
                    stream_id: bridge.stream_id,
                    data: b"llo".to_vec(),
                    binary: false,
                    more: false,
                })
                .unwrap(),
            )
            .await;
        let Some(ThctlWebSocketEvent::Message { data, binary }) = bridge.events.recv().await else {
            panic!("expected text message");
        };
        assert_eq!(data, b"hello");
        assert!(!binary);

        broker
            .receive_control_frame(
                "cp_a",
                ThctlInstanceControlMessage::stream_pause(bridge.stream_id),
            )
            .await;
        assert!(matches!(
            bridge.events.recv().await,
            Some(ThctlWebSocketEvent::Pause)
        ));
        broker
            .receive_control_frame(
                "cp_a",
                ThctlInstanceControlMessage::stream_resume(bridge.stream_id),
            )
            .await;
        assert!(matches!(
            bridge.events.recv().await,
            Some(ThctlWebSocketEvent::Resume)
        ));

        broker
            .send_web_socket_message(bridge.stream_id, "cp_a", &[0, 255, 10], true)
            .await
            .expect("binary local message");
        let frame = next_data(&mut harness.receiver).await;
        assert_eq!(frame.data, vec![0, 255, 10]);
        assert!(frame.binary);
        broker
            .close_web_socket(bridge.stream_id, "cp_a", 4001, "Authorization changed.")
            .await;
        assert!(matches!(
            next_control(&mut harness.receiver).await,
            ThctlInstanceControlMessage::StreamClose { code: 4001, .. }
        ));
        broker
            .receive_control_frame(
                "cp_a",
                ThctlInstanceControlMessage::StreamClose {
                    stream_id: bridge.stream_id,
                    code: 4001,
                    reason: "Authorization changed.".to_string(),
                },
            )
            .await;
        assert!(bridge.events.recv().await.is_none());
    }

    #[tokio::test]
    async fn queues_local_websocket_messages_until_opened_or_resumed() {
        let mut harness = harness();
        let broker = Arc::new(harness.broker);
        let mut bridge = broker
            .begin_web_socket("instance-secret", "/api/events", Vec::new(), None, false)
            .await
            .expect("websocket bridge");
        let _ = next_control(&mut harness.receiver).await;

        broker
            .send_web_socket_message(bridge.stream_id, "cp_a", b"before-open", false)
            .await
            .expect("queued before open");
        assert!(harness.receiver.try_recv().is_err());

        broker
            .receive_control_frame(
                "cp_a",
                ThctlInstanceControlMessage::StreamOpened {
                    stream_id: bridge.stream_id,
                    kind: ThctlInstanceStreamKind::Websocket,
                    status: None,
                    headers: None,
                    protocols: Some(Vec::new()),
                },
            )
            .await;
        assert!(matches!(
            bridge.events.recv().await,
            Some(ThctlWebSocketEvent::Opened)
        ));
        let opened = next_data(&mut harness.receiver).await;
        assert_eq!(opened.data, b"before-open");
        assert!(!opened.binary);

        broker
            .receive_control_frame(
                "cp_a",
                ThctlInstanceControlMessage::stream_pause(bridge.stream_id),
            )
            .await;
        assert!(matches!(
            bridge.events.recv().await,
            Some(ThctlWebSocketEvent::Pause)
        ));
        broker
            .send_web_socket_message(bridge.stream_id, "cp_a", &[1, 2, 3], true)
            .await
            .expect("queued while paused");
        assert!(harness.receiver.try_recv().is_err());

        broker
            .receive_control_frame(
                "cp_a",
                ThctlInstanceControlMessage::stream_resume(bridge.stream_id),
            )
            .await;
        assert!(matches!(
            bridge.events.recv().await,
            Some(ThctlWebSocketEvent::Resume)
        ));
        let resumed = next_data(&mut harness.receiver).await;
        assert_eq!(resumed.data, vec![1, 2, 3]);
        assert!(resumed.binary);
    }

    #[tokio::test]
    async fn closes_remote_websocket_stream_when_event_queue_is_full() {
        let mut harness = harness();
        let broker = Arc::new(harness.broker);
        let mut bridge = broker
            .begin_web_socket("instance-secret", "/api/events", Vec::new(), None, false)
            .await
            .expect("websocket bridge");
        let _ = next_control(&mut harness.receiver).await;
        broker
            .receive_control_frame(
                "cp_a",
                ThctlInstanceControlMessage::StreamOpened {
                    stream_id: bridge.stream_id,
                    kind: ThctlInstanceStreamKind::Websocket,
                    status: None,
                    headers: None,
                    protocols: Some(Vec::new()),
                },
            )
            .await;
        assert!(matches!(
            bridge.events.recv().await,
            Some(ThctlWebSocketEvent::Opened)
        ));

        for index in 0..=MAX_WS_EVENTS {
            broker
                .receive_data_frame(
                    "cp_a",
                    &encode_thctl_instance_stream_data_frame(&ThctlInstanceStreamDataFrame {
                        stream_id: bridge.stream_id,
                        data: index.to_string().into_bytes(),
                        binary: false,
                        more: false,
                    })
                    .unwrap(),
                )
                .await;
        }

        let close = tokio::time::timeout(Duration::from_secs(1), async {
            loop {
                match next_control(&mut harness.receiver).await {
                    ThctlInstanceControlMessage::StreamClose { code, reason, .. } => {
                        return (code, reason)
                    }
                    _ => continue,
                }
            }
        })
        .await
        .expect("stream close");
        assert_eq!(close.0, 1013);
        assert!(close.1.contains("too slow"));
    }

    #[tokio::test]
    async fn pauses_and_resumes_remote_websocket_output_on_event_backpressure() {
        let mut harness = harness();
        let broker = Arc::new(harness.broker);
        let mut bridge = broker
            .begin_web_socket("instance-secret", "/api/events", Vec::new(), None, false)
            .await
            .expect("websocket bridge");
        let _ = next_control(&mut harness.receiver).await;
        broker
            .receive_control_frame(
                "cp_a",
                ThctlInstanceControlMessage::StreamOpened {
                    stream_id: bridge.stream_id,
                    kind: ThctlInstanceStreamKind::Websocket,
                    status: None,
                    headers: None,
                    protocols: Some(Vec::new()),
                },
            )
            .await;
        assert!(matches!(
            bridge.events.recv().await,
            Some(ThctlWebSocketEvent::Opened)
        ));

        for index in 0..=MAX_WS_EVENTS - WS_PAUSE_AT_CAPACITY {
            broker
                .receive_data_frame(
                    "cp_a",
                    &encode_thctl_instance_stream_data_frame(&ThctlInstanceStreamDataFrame {
                        stream_id: bridge.stream_id,
                        data: index.to_string().into_bytes(),
                        binary: false,
                        more: false,
                    })
                    .unwrap(),
                )
                .await;
        }
        let pause =
            tokio::time::timeout(Duration::from_secs(1), next_control(&mut harness.receiver))
                .await
                .expect("stream pause");
        assert!(matches!(
            pause,
            ThctlInstanceControlMessage::StreamPause { .. }
        ));

        for _ in 0..=WS_RESUME_AT_CAPACITY - WS_PAUSE_AT_CAPACITY {
            assert!(bridge.events.recv().await.is_some());
            broker
                .web_socket_event_drained("cp_a", bridge.stream_id)
                .await;
        }
        let resume =
            tokio::time::timeout(Duration::from_secs(1), next_control(&mut harness.receiver))
                .await
                .expect("stream resume");
        assert!(matches!(
            resume,
            ThctlInstanceControlMessage::StreamResume { .. }
        ));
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
        assert!(matches!(
            bridge.events.recv().await,
            Some(ThctlWebSocketEvent::Close { code: 1001, .. })
        ));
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

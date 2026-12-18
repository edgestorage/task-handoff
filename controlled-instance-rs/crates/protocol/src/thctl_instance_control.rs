use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use thiserror::Error;

use crate::{
    THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION, THCTL_INSTANCE_STREAM_TRANSPORT_MAX_FRAME_BYTES,
    THCTL_INSTANCE_STREAM_TRANSPORT_MAX_STREAMS, THCTL_INSTANCE_STREAM_TRANSPORT_PROTOCOL_VERSION,
};

/// Private controlled-instance <-> managed thctl transport. This protocol is
/// intentionally separate from the public connection capability.
pub const THCTL_INSTANCE_CLI_PROTOCOL_VERSION: &str = "2026-11-26";
pub const THCTL_INSTANCE_CLI_WEBSOCKET_PATH: &str = "/api/internal/thctl-instance-connection";
pub const THCTL_INSTANCE_CLI_WEBSOCKET_SUBPROTOCOL: &str = "task-handoff.thctl-instance.2026-11-26";
pub const THCTL_INSTANCE_WEBSOCKET_ATTACHED: &str = "thctl-websocket-attached";
pub const THCTL_INSTANCE_CLI_ENDPOINT_ENV: &str = "TASK_HANDOFF_THCTL_INSTANCE_ENDPOINT";
pub const THCTL_INSTANCE_CLI_CREDENTIAL_ENV: &str = "TASK_HANDOFF_THCTL_INSTANCE_CREDENTIAL";
pub const THCTL_INSTANCE_CLI_CONTROL_PLANE_ENV: &str = "TASK_HANDOFF_THCTL_CONTROL_PLANE_ID";
/// The exact package version owned by the managed app catalog.
pub const THCTL_INSTANCE_CLI_MANAGED_VERSION: &str = env!("THCTL_INSTANCE_CLI_MANAGED_VERSION");
pub const THCTL_INSTANCE_BROKER_HTTP_PATH: &str = "/api/internal/thctl-instance-http";
pub const THCTL_INSTANCE_BROKER_WEBSOCKET_PATH: &str = "/api/internal/thctl-instance-ws";

pub const THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES: usize =
    THCTL_INSTANCE_STREAM_TRANSPORT_MAX_FRAME_BYTES;
pub const THCTL_INSTANCE_STREAM_MAX_STREAMS: usize = THCTL_INSTANCE_STREAM_TRANSPORT_MAX_STREAMS;
pub const THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES: usize = 8 * 1024 * 1024;
pub const THCTL_INSTANCE_STREAM_HIGH_WATER_BYTES: usize = 1024 * 1024;
pub const THCTL_INSTANCE_STREAM_MAX_QUEUED_BYTES: usize = 4 * 1024 * 1024;

pub type ThctlInstanceHttpHeaders = BTreeMap<String, String>;

/// Instance-local broker request produced by an ordinary `thctl` process.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThctlInstanceBrokerHttpRequest {
    pub method: String,
    pub path: String,
    #[serde(default)]
    pub headers: ThctlInstanceHttpHeaders,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body_base64: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub control_plane_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub write_confirmed: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThctlInstanceBrokerHttpResponse {
    pub status: u16,
    #[serde(default)]
    pub headers: ThctlInstanceHttpHeaders,
    pub body_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ThctlInstanceStreamTransportCapabilities {
    #[serde(default)]
    pub supported: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protocol_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_frame_bytes: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_streams: Option<usize>,
}

impl ThctlInstanceStreamTransportCapabilities {
    pub fn supported() -> Self {
        Self {
            supported: true,
            protocol_version: Some(THCTL_INSTANCE_STREAM_TRANSPORT_PROTOCOL_VERSION.to_string()),
            max_frame_bytes: Some(THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES),
            max_streams: Some(THCTL_INSTANCE_STREAM_MAX_STREAMS),
        }
    }

    pub fn normalized(self) -> Self {
        if !self.supported
            || self.protocol_version.as_deref()
                != Some(THCTL_INSTANCE_STREAM_TRANSPORT_PROTOCOL_VERSION)
        {
            return Self::default();
        }
        Self {
            supported: true,
            protocol_version: Some(THCTL_INSTANCE_STREAM_TRANSPORT_PROTOCOL_VERSION.to_string()),
            max_frame_bytes: Some(
                self.max_frame_bytes
                    .unwrap_or(THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES)
                    .min(THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES),
            ),
            max_streams: Some(
                self.max_streams
                    .unwrap_or(THCTL_INSTANCE_STREAM_MAX_STREAMS)
                    .min(THCTL_INSTANCE_STREAM_MAX_STREAMS),
            ),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ThctlInstanceStreamKind {
    Http,
    Websocket,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ThctlInstanceControlError {
    pub code: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

impl ThctlInstanceControlError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            details: None,
        }
    }

    pub fn with_details(mut self, details: Value) -> Self {
        self.details = Some(details);
        self
    }
}

/// Private Control Plane -> instance channel. Event payloads stay
/// identifier-only; the HTTP snapshot remains the authority. Stream control
/// frames share the physical socket and binary frames carry their payload.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type")]
pub enum ThctlInstanceControlMessage {
    #[serde(rename = "hello", rename_all = "camelCase")]
    Hello {
        protocol_version: String,
        control_plane_id: String,
        display_name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        address: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        stream_transport: Option<ThctlInstanceStreamTransportCapabilities>,
    },
    #[serde(rename = "ready", rename_all = "camelCase")]
    Ready {
        protocol_version: String,
        instance_id: String,
        generation: String,
        revision: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        stream_transport: Option<ThctlInstanceStreamTransportCapabilities>,
    },
    #[serde(
        rename = "thctl.instance-connections.changed",
        rename_all = "camelCase"
    )]
    Changed {
        instance_id: String,
        generation: String,
        revision: u64,
    },
    #[serde(rename = "stream-open", rename_all = "camelCase")]
    StreamOpen {
        stream_id: u32,
        kind: ThctlInstanceStreamKind,
        path: String,
        #[serde(default)]
        headers: ThctlInstanceHttpHeaders,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        write_confirmed: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        method: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        protocols: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attachment_id: Option<String>,
    },
    #[serde(rename = "stream-opened", rename_all = "camelCase")]
    StreamOpened {
        stream_id: u32,
        kind: ThctlInstanceStreamKind,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        status: Option<u16>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        headers: Option<ThctlInstanceHttpHeaders>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        protocols: Option<Vec<String>>,
    },
    #[serde(rename = "stream-end", rename_all = "camelCase")]
    StreamEnd { stream_id: u32 },
    #[serde(rename = "stream-pause", rename_all = "camelCase")]
    StreamPause { stream_id: u32 },
    #[serde(rename = "stream-resume", rename_all = "camelCase")]
    StreamResume { stream_id: u32 },
    #[serde(rename = "stream-cancel", rename_all = "camelCase")]
    StreamCancel {
        stream_id: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    #[serde(rename = "stream-close", rename_all = "camelCase")]
    StreamClose {
        stream_id: u32,
        #[serde(default = "default_close_code")]
        code: u16,
        #[serde(default)]
        reason: String,
    },
    #[serde(rename = "stream-error", rename_all = "camelCase")]
    StreamError {
        stream_id: u32,
        error: ThctlInstanceControlError,
    },
    #[serde(rename = "error")]
    Error { code: String, message: String },
}

impl ThctlInstanceControlMessage {
    pub fn hello(control_plane_id: impl Into<String>, display_name: impl Into<String>) -> Self {
        Self::Hello {
            protocol_version: THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION.to_string(),
            control_plane_id: control_plane_id.into(),
            display_name: display_name.into(),
            address: None,
            stream_transport: Some(ThctlInstanceStreamTransportCapabilities::supported()),
        }
    }

    pub fn ready(
        instance_id: impl Into<String>,
        generation: impl Into<String>,
        revision: u64,
    ) -> Self {
        Self::Ready {
            protocol_version: THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION.to_string(),
            instance_id: instance_id.into(),
            generation: generation.into(),
            revision,
            stream_transport: Some(ThctlInstanceStreamTransportCapabilities::supported()),
        }
    }

    pub fn changed(
        instance_id: impl Into<String>,
        generation: impl Into<String>,
        revision: u64,
    ) -> Self {
        Self::Changed {
            instance_id: instance_id.into(),
            generation: generation.into(),
            revision,
        }
    }

    pub fn error(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self::Error {
            code: code.into(),
            message: message.into(),
        }
    }

    pub fn stream_open_http(
        stream_id: u32,
        method: impl Into<String>,
        path: impl Into<String>,
        headers: ThctlInstanceHttpHeaders,
        write_confirmed: Option<bool>,
    ) -> Self {
        Self::StreamOpen {
            stream_id,
            kind: ThctlInstanceStreamKind::Http,
            path: path.into(),
            headers,
            write_confirmed,
            method: Some(method.into()),
            protocols: None,
            attachment_id: None,
        }
    }

    pub fn stream_open_websocket(
        stream_id: u32,
        path: impl Into<String>,
        protocols: Vec<String>,
        write_confirmed: Option<bool>,
        attachment_id: String,
    ) -> Self {
        Self::StreamOpen {
            stream_id,
            kind: ThctlInstanceStreamKind::Websocket,
            path: path.into(),
            headers: ThctlInstanceHttpHeaders::new(),
            write_confirmed,
            method: None,
            protocols: Some(protocols),
            attachment_id: Some(attachment_id),
        }
    }

    pub fn stream_end(stream_id: u32) -> Self {
        Self::StreamEnd { stream_id }
    }

    pub fn stream_pause(stream_id: u32) -> Self {
        Self::StreamPause { stream_id }
    }

    pub fn stream_resume(stream_id: u32) -> Self {
        Self::StreamResume { stream_id }
    }

    pub fn stream_cancel(stream_id: u32, reason: Option<String>) -> Self {
        Self::StreamCancel { stream_id, reason }
    }

    pub fn stream_close(stream_id: u32, code: u16, reason: impl Into<String>) -> Self {
        Self::StreamClose {
            stream_id,
            code,
            reason: reason.into(),
        }
    }

    pub fn stream_error(stream_id: u32, error: ThctlInstanceControlError) -> Self {
        Self::StreamError { stream_id, error }
    }

    pub fn stream_id(&self) -> Option<u32> {
        match self {
            Self::StreamOpen { stream_id, .. }
            | Self::StreamOpened { stream_id, .. }
            | Self::StreamEnd { stream_id }
            | Self::StreamPause { stream_id }
            | Self::StreamResume { stream_id }
            | Self::StreamCancel { stream_id, .. }
            | Self::StreamClose { stream_id, .. }
            | Self::StreamError { stream_id, .. } => Some(*stream_id),
            _ => None,
        }
    }
}

fn default_close_code() -> u16 {
    1000
}

/// Writer input for one approved physical channel. Control frames are JSON,
/// binary payloads stay binary and are never wrapped in a text envelope.
#[derive(Debug, Clone, PartialEq)]
pub enum ThctlInstanceChannelFrame {
    Control(ThctlInstanceControlMessage),
    Binary(Vec<u8>),
}

impl From<ThctlInstanceControlMessage> for ThctlInstanceChannelFrame {
    fn from(value: ThctlInstanceControlMessage) -> Self {
        Self::Control(value)
    }
}

pub const BINARY_STREAM_FRAME_MAGIC: u8 = 0xb2;
pub const BINARY_STREAM_FRAME_VERSION: u8 = 2;
pub const BINARY_STREAM_FRAME_HEADER_BYTES: usize = 8;
pub const BINARY_STREAM_FRAME_FLAG_BINARY: u8 = 0x01;
pub const BINARY_STREAM_FRAME_FLAG_MORE: u8 = 0x02;
const BINARY_STREAM_FRAME_KNOWN_FLAGS: u8 =
    BINARY_STREAM_FRAME_FLAG_BINARY | BINARY_STREAM_FRAME_FLAG_MORE;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThctlInstanceStreamDataFrame {
    pub stream_id: u32,
    pub data: Vec<u8>,
    pub binary: bool,
    pub more: bool,
}

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum ThctlInstanceStreamFrameError {
    #[error("Binary stream frame is invalid.")]
    Invalid,
    #[error("Binary stream frame is too large.")]
    TooLarge,
    #[error("Binary stream frame stream id is invalid.")]
    StreamInvalid,
}

pub fn is_thctl_instance_stream_data_frame(raw: &[u8]) -> bool {
    raw.first().copied() == Some(BINARY_STREAM_FRAME_MAGIC)
}

pub fn encode_thctl_instance_stream_data_frame(
    frame: &ThctlInstanceStreamDataFrame,
) -> Result<Vec<u8>, ThctlInstanceStreamFrameError> {
    encode_binary_stream_frame(frame, THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES)
}

pub fn decode_thctl_instance_stream_data_frame(
    raw: &[u8],
) -> Result<ThctlInstanceStreamDataFrame, ThctlInstanceStreamFrameError> {
    decode_binary_stream_frame(raw, THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES)
}

pub fn encode_binary_stream_frame(
    frame: &ThctlInstanceStreamDataFrame,
    max_frame_bytes: usize,
) -> Result<Vec<u8>, ThctlInstanceStreamFrameError> {
    if frame.stream_id == 0 {
        return Err(ThctlInstanceStreamFrameError::StreamInvalid);
    }
    if frame.data.len() > max_frame_bytes {
        return Err(ThctlInstanceStreamFrameError::TooLarge);
    }
    let mut output = Vec::with_capacity(BINARY_STREAM_FRAME_HEADER_BYTES + frame.data.len());
    output.push(BINARY_STREAM_FRAME_MAGIC);
    output.push(BINARY_STREAM_FRAME_VERSION);
    output.push(
        (if frame.binary {
            BINARY_STREAM_FRAME_FLAG_BINARY
        } else {
            0
        }) | (if frame.more {
            BINARY_STREAM_FRAME_FLAG_MORE
        } else {
            0
        }),
    );
    output.extend_from_slice(&frame.stream_id.to_be_bytes());
    // Byte 7 is reserved by the shared node-relay wire layout. Keep the
    // existing 8-byte header even though the stream id only needs four bytes.
    output.push(0);
    output.extend_from_slice(&frame.data);
    Ok(output)
}

pub fn decode_binary_stream_frame(
    raw: &[u8],
    max_frame_bytes: usize,
) -> Result<ThctlInstanceStreamDataFrame, ThctlInstanceStreamFrameError> {
    if raw.len() < BINARY_STREAM_FRAME_HEADER_BYTES
        || raw[0] != BINARY_STREAM_FRAME_MAGIC
        || raw[1] != BINARY_STREAM_FRAME_VERSION
    {
        return Err(ThctlInstanceStreamFrameError::Invalid);
    }
    let flags = raw[2];
    if flags & !BINARY_STREAM_FRAME_KNOWN_FLAGS != 0 {
        return Err(ThctlInstanceStreamFrameError::Invalid);
    }
    let data = &raw[BINARY_STREAM_FRAME_HEADER_BYTES..];
    if data.len() > max_frame_bytes {
        return Err(ThctlInstanceStreamFrameError::TooLarge);
    }
    let stream_id = u32::from_be_bytes([raw[3], raw[4], raw[5], raw[6]]);
    if stream_id == 0 {
        return Err(ThctlInstanceStreamFrameError::StreamInvalid);
    }
    Ok(ThctlInstanceStreamDataFrame {
        stream_id,
        data: data.to_vec(),
        binary: flags & BINARY_STREAM_FRAME_FLAG_BINARY != 0,
        more: flags & BINARY_STREAM_FRAME_FLAG_MORE != 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn managed_thctl_version_matches_build_resolution() {
        let shared: Value =
            serde_json::from_str(include_str!("../../../../shared/managed-app-versions.json"))
                .expect("shared managed app versions");
        let fallback = shared["thctl"].as_str().expect("shared thctl version");
        let expected = std::env::var("TASK_HANDOFF_THCTL_MANAGED_VERSION")
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| fallback.to_string());
        assert_eq!(THCTL_INSTANCE_CLI_MANAGED_VERSION, expected);
    }

    #[test]
    fn control_messages_keep_private_and_public_discriminators() {
        assert_eq!(
            serde_json::to_value(ThctlInstanceControlMessage::hello("cp_1", "Alpha"))
                .expect("hello"),
            json!({
                "type": "hello",
                "protocolVersion": THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
                "controlPlaneId": "cp_1",
                "displayName": "Alpha",
                "streamTransport": {
                    "supported": true,
                    "protocolVersion": THCTL_INSTANCE_STREAM_TRANSPORT_PROTOCOL_VERSION,
                    "maxFrameBytes": THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES,
                    "maxStreams": THCTL_INSTANCE_STREAM_MAX_STREAMS
                }
            })
        );
        let changed: ThctlInstanceControlMessage = serde_json::from_value(json!({
            "type": "thctl.instance-connections.changed",
            "instanceId": "instance_1",
            "generation": "generation_1",
            "revision": 4
        }))
        .expect("changed");
        assert!(matches!(
            changed,
            ThctlInstanceControlMessage::Changed { revision: 4, .. }
        ));
    }

    #[test]
    fn stream_control_frames_match_the_node_wire_contract() {
        let open: ThctlInstanceControlMessage = serde_json::from_value(json!({
            "type": "stream-open",
            "streamId": 7,
            "kind": "http",
            "method": "GET",
            "path": "/api/instance-board",
            "headers": {},
        }))
        .expect("stream open");
        assert!(matches!(
            open,
            ThctlInstanceControlMessage::StreamOpen {
                stream_id: 7,
                kind: ThctlInstanceStreamKind::Http,
                ..
            }
        ));
        let opened = ThctlInstanceControlMessage::StreamOpened {
            stream_id: 7,
            kind: ThctlInstanceStreamKind::Http,
            status: Some(200),
            headers: Some(ThctlInstanceHttpHeaders::from([(
                "content-type".to_string(),
                "application/json".to_string(),
            )])),
            protocols: None,
        };
        assert_eq!(opened.stream_id(), Some(7));
        let close: ThctlInstanceControlMessage = serde_json::from_value(json!({
            "type": "stream-close",
            "streamId": 7
        }))
        .expect("stream close");
        assert!(matches!(
            close,
            ThctlInstanceControlMessage::StreamClose { code: 1000, .. }
        ));
    }

    #[test]
    fn binary_frames_preserve_text_binary_fragmentation_and_empty_payloads() {
        for frame in [
            ThctlInstanceStreamDataFrame {
                stream_id: 1,
                data: b"hello".to_vec(),
                binary: false,
                more: false,
            },
            ThctlInstanceStreamDataFrame {
                stream_id: 2,
                data: vec![0, 255, 10],
                binary: true,
                more: true,
            },
            ThctlInstanceStreamDataFrame {
                stream_id: 3,
                data: Vec::new(),
                binary: true,
                more: false,
            },
        ] {
            let encoded = encode_thctl_instance_stream_data_frame(&frame).expect("encode");
            assert_eq!(encoded[0], BINARY_STREAM_FRAME_MAGIC);
            assert_eq!(encoded[1], BINARY_STREAM_FRAME_VERSION);
            assert_eq!(
                decode_thctl_instance_stream_data_frame(&encoded).expect("decode"),
                frame
            );
        }
    }

    #[test]
    fn binary_frames_reject_invalid_limits_and_stream_ids() {
        assert_eq!(
            decode_binary_stream_frame(&[BINARY_STREAM_FRAME_MAGIC, 2, 0, 0, 0, 0, 0, 1], 4),
            Err(ThctlInstanceStreamFrameError::StreamInvalid)
        );
        assert_eq!(
            encode_binary_stream_frame(
                &ThctlInstanceStreamDataFrame {
                    stream_id: 1,
                    data: vec![0; 5],
                    binary: true,
                    more: false,
                },
                4
            ),
            Err(ThctlInstanceStreamFrameError::TooLarge)
        );
        assert_eq!(
            decode_binary_stream_frame(&[BINARY_STREAM_FRAME_MAGIC, 3, 0, 0, 0, 0, 0, 1], 4),
            Err(ThctlInstanceStreamFrameError::Invalid)
        );
    }
}

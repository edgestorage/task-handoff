//! WebRTC boundary for the G1 synthetic vertical slice. No host input/OS capture.
use crate::{
    channel::{Channel, MAX_CLIPBOARD_WIRE, MAX_MESSAGE},
    error::MediaStage,
    synthetic::SyntheticInput,
    traits::{CapturePrecision, PointerMapping},
};
use anyhow::Context;
use async_trait::async_trait;
use bytes::Bytes;
use rtc::{
    interceptor::{
        BandwidthEstimator, EstimatorStats, Gcc, Interceptor, Packet, PacketReport, Slot,
        StreamInfo, TaggedPacket,
    },
    media::Sample,
    media_stream::MediaStreamTrack,
    rtp_transceiver::rtp_sender::{
        RTCRtpCodec, RTCRtpCodecParameters, RTCRtpCodingParameters, RTCRtpEncodingParameters,
        RtpCodecKind,
    },
    sansio::Protocol,
};
use std::{
    collections::VecDeque,
    future::Future,
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tokio::{
    sync::{mpsc, Notify},
    task::JoinSet,
};
use webrtc::{
    data_channel::{DataChannel, DataChannelEvent, RTCDataChannelInit},
    media_stream::{
        track_local::{static_rtp::TrackLocalStaticRTP, TrackLocal},
        Track,
    },
    peer_connection::*,
};

const GEOMETRY_PROBE_INTERVAL: Duration = Duration::from_millis(100);
/// While the desktop is unavailable (UAC secure desktop, lock screen, display
/// mode switch) capture is retried at this interval instead of failing the
/// peer. The RTP timeline resumes from the gap measured on the next frame.
const CAPTURE_RETRY: Duration = Duration::from_millis(500);

/// Desktop transitions invalidate native capture without ending the session.
fn transient_capture_error(error: &anyhow::Error) -> bool {
    matches!(
        error.downcast_ref::<crate::error::BackendError>(),
        Some(
            crate::error::BackendError::DesktopUnavailable
                | crate::error::BackendError::CaptureFailed
                | crate::error::BackendError::CaptureUnavailable
        )
    )
}

fn transient_capture_cause(error: &anyhow::Error) -> crate::error::BackendError {
    error
        .downcast_ref::<crate::error::BackendError>()
        .copied()
        .unwrap_or(crate::error::BackendError::CaptureUnavailable)
}

/// Capture may fail while Windows switches desktops for UAC or the lock
/// screen. Keep the peer alive, but retry at a bounded cadence instead of
/// stopping and restarting the native stream on every frame tick.
struct CaptureSuspension {
    suspended: bool,
    retry_at: Instant,
}

impl CaptureSuspension {
    fn new() -> Self {
        Self {
            suspended: false,
            retry_at: Instant::now(),
        }
    }

    fn should_skip(&self, now: Instant) -> bool {
        self.suspended && now < self.retry_at
    }

    /// Returns true only on the transition into suspension, so the control
    /// channel receives one notice rather than one per failed retry.
    fn record_failure(&mut self, now: Instant) -> bool {
        let notify = !self.suspended;
        self.suspended = true;
        self.retry_at = now + CAPTURE_RETRY;
        notify
    }

    /// Returns true when a real frame ends an active suspension. An empty
    /// capture result is not enough to hide the viewer overlay.
    fn record_capture(&mut self, frame_present: bool) -> bool {
        if self.suspended && frame_present {
            self.suspended = false;
            true
        } else {
            false
        }
    }
}

pub enum PeerEvent {
    Connected(String),
    Disconnected(String),
    Recovering(String),
    Recovered(String),
    Failed(String),
    GeometryUnstable {
        session: String,
        acknowledged: tokio::sync::oneshot::Sender<()>,
    },
    GeometryChanged {
        session: String,
        geometry: crate::traits::Geometry,
        acknowledged: tokio::sync::oneshot::Sender<bool>,
    },
    PointerMapping {
        session: String,
        mapping: PointerMapping,
    },
    BackendFailed {
        session: String,
        cause: crate::error::BackendError,
    },
    CaptureSuspended {
        session: String,
        cause: crate::error::BackendError,
    },
    CaptureResumed {
        session: String,
    },
    Channel {
        session: String,
        kind: Channel,
        channel: Arc<dyn DataChannel>,
    },
    Message {
        session: String,
        kind: Channel,
        bytes: Vec<u8>,
        received: Instant,
    },
}

/// One converted frame handed from the capture worker to the encoder worker.
#[cfg(not(target_os = "macos"))]
struct PendingFrame {
    frame: crate::video::Frame,
    budget: crate::video::Budget,
    idr: bool,
    bitrate: u32,
}

/// Native readback waiting for the dedicated scaling worker.
#[cfg(target_os = "windows")]
struct PendingCapture {
    frame: crate::capture::CapturedFrame,
    budget: crate::video::Budget,
    idr: bool,
    bitrate: u32,
}

/// Budget for the encode pipeline. Software encoders cannot hold an uncapped
/// 1080p60 target on every machine, so the automatic budget reserves headroom
/// for scheduling jitter. An explicit client resolution stays authoritative.
fn select_budget(
    capture: (u32, u32),
    bitrate: u32,
    limits: crate::codec::Limits,
    resolution: Option<(u32, u32)>,
    frame_rate: Option<u32>,
    software: bool,
) -> crate::video::Budget {
    let budget = crate::video::Budget::select_with_limits_resolution_and_fps(
        capture.0, capture.1, bitrate, limits, resolution, frame_rate,
    );
    if resolution.is_none() {
        let budget = budget.limit_dimensions(
            crate::video::HARDWARE_AUTOMATIC_MAX_WIDTH,
            crate::video::HARDWARE_AUTOMATIC_MAX_HEIGHT,
        );
        if software && budget.fps >= crate::video::MAX_FRAME_RATE {
            budget.limit_pixels(crate::video::SOFTWARE_60_MAX_PIXELS)
        } else {
            budget
        }
    } else {
        budget
    }
}

pub struct MediaControl {
    pub pacing: Arc<crate::pacing::PacingFeedback>,
    pub paused: AtomicBool,
    pub webrtc_ready: AtomicBool,
    pub idr: AtomicBool,
    pub input: Mutex<SyntheticInput>,
    format: Mutex<Option<crate::codec::Format>>,
    resolution: Mutex<Option<(u32, u32)>>,
    frame_rate: Mutex<Option<u32>>,
    capture_precision: Mutex<CapturePrecision>,
    pub wake: Notify,
    pub frames_sent: AtomicU64,
    pub frame_budget_drops: AtomicU64,
    pub keyframes_sent: AtomicU64,
    pub encoded_width: AtomicU64,
    pub encoded_height: AtomicU64,
    pub encoded_fps: AtomicU64,
    encoder_name: Mutex<Option<&'static str>>,
    fallback: Mutex<Option<mpsc::Sender<remote_desktop_protocol::fallback::EncodedFrame>>>,
}
impl Default for MediaControl {
    fn default() -> Self {
        Self {
            pacing: Arc::new(crate::pacing::PacingFeedback::default()),
            paused: AtomicBool::new(true),
            webrtc_ready: AtomicBool::new(false),
            idr: AtomicBool::new(true),
            input: Mutex::new(SyntheticInput::default()),
            format: Mutex::new(None),
            resolution: Mutex::new(None),
            frame_rate: Mutex::new(None),
            capture_precision: Mutex::new(CapturePrecision::Auto),
            wake: Notify::new(),
            frames_sent: AtomicU64::new(0),
            frame_budget_drops: AtomicU64::new(0),
            keyframes_sent: AtomicU64::new(0),
            encoded_width: AtomicU64::new(0),
            encoded_height: AtomicU64::new(0),
            encoded_fps: AtomicU64::new(0),
            encoder_name: Mutex::new(None),
            fallback: Mutex::new(None),
        }
    }
}
impl MediaControl {
    pub fn pause(&self, paused: bool) {
        let previous = self.paused.swap(paused, Ordering::SeqCst);
        self.pacing.paused.store(paused, Ordering::SeqCst);
        if previous && !paused {
            self.idr.store(true, Ordering::SeqCst);
        }
        if previous != paused {
            self.wake.notify_one();
        }
    }
    pub fn set_stream_limits(&self, resolution: Option<(u32, u32)>, frame_rate: Option<u32>) {
        *self.resolution.lock().unwrap() = resolution;
        *self.frame_rate.lock().unwrap() = frame_rate;
        self.idr.store(true, Ordering::SeqCst);
        self.wake.notify_one();
    }
    pub fn set_capture_precision(&self, precision: CapturePrecision) {
        if *self.capture_precision.lock().unwrap() == precision {
            return;
        }
        *self.capture_precision.lock().unwrap() = precision;
        self.idr.store(true, Ordering::SeqCst);
        self.wake.notify_one();
    }
    pub fn capture_precision(&self) -> CapturePrecision {
        *self.capture_precision.lock().unwrap()
    }
    pub fn resolution_limit(&self) -> Option<(u32, u32)> {
        *self.resolution.lock().unwrap()
    }
    pub fn frame_rate_limit(&self) -> Option<u32> {
        *self.frame_rate.lock().unwrap()
    }
    pub fn set_fallback(
        &self,
        sender: Option<mpsc::Sender<remote_desktop_protocol::fallback::EncodedFrame>>,
    ) {
        *self.fallback.lock().unwrap() = sender;
        self.idr.store(true, Ordering::SeqCst);
        self.wake.notify_one();
    }
    pub fn set_webrtc_ready(&self, ready: bool) {
        self.webrtc_ready.store(ready, Ordering::SeqCst);
    }
    /// Pin the fallback envelope before the encoder loop starts. WebRTC may
    /// never have finished negotiating, and its negotiated ceiling can be
    /// higher than the fallback clients support, so the fallback profile is the
    /// authority while this transport is active.
    pub fn set_fallback_format(
        &self,
        codec: crate::codec::VideoCodec,
        limits: crate::codec::Limits,
    ) {
        let mut format = self.format.lock().unwrap();
        let payload_type = format.map_or(96, |format| format.payload_type);
        *format = Some(crate::codec::Format {
            payload_type,
            codec,
            limits,
        });
    }
    pub fn video_codec(&self) -> crate::codec::VideoCodec {
        self.format
            .lock()
            .unwrap()
            .map_or(crate::codec::VideoCodec::H264, |format| format.codec)
    }
    pub fn fallback_sender(
        &self,
    ) -> Option<mpsc::Sender<remote_desktop_protocol::fallback::EncodedFrame>> {
        self.fallback.lock().unwrap().clone()
    }
}
struct TaskSet {
    closing: AtomicBool,
    tasks: Mutex<JoinSet<()>>,
}

impl TaskSet {
    fn new() -> Self {
        Self {
            closing: AtomicBool::new(false),
            tasks: Mutex::new(JoinSet::new()),
        }
    }

    fn spawn<F>(&self, task: F) -> bool
    where
        F: Future<Output = ()> + Send + 'static,
    {
        if self.closing.load(Ordering::Acquire) {
            return false;
        }
        let mut tasks = self.tasks.lock().unwrap();
        if self.closing.load(Ordering::Acquire) {
            return false;
        }
        tasks.spawn(task);
        true
    }

    fn abort(&self) {
        self.closing.store(true, Ordering::Release);
        self.tasks.lock().unwrap().abort_all();
    }

    async fn shutdown(&self) {
        self.closing.store(true, Ordering::Release);
        let mut tasks = {
            let mut tasks = self.tasks.lock().unwrap();
            std::mem::take(&mut *tasks)
        };
        tasks.shutdown().await;
    }

    #[cfg(test)]
    fn is_empty(&self) -> bool {
        self.tasks.lock().unwrap().is_empty()
    }
}

struct Handler {
    session: String,
    events: mpsc::Sender<PeerEvent>,
    gather: tokio::sync::watch::Sender<u64>,
    tasks: Arc<TaskSet>,
    channels: AtomicU8,
}
#[async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
        if state == RTCIceGatheringState::Complete {
            self.gather.send_modify(|generation| *generation += 1);
        }
    }
    async fn on_ice_connection_state_change(&self, state: RTCIceConnectionState) {
        let event = match state {
            RTCIceConnectionState::Checking => PeerEvent::Recovering(self.session.clone()),
            RTCIceConnectionState::Connected | RTCIceConnectionState::Completed => {
                PeerEvent::Recovered(self.session.clone())
            }
            _ => return,
        };
        let _ = self.events.send(event).await;
    }
    async fn on_connection_state_change(&self, state: RTCPeerConnectionState) {
        let event = match state {
            RTCPeerConnectionState::Connected => PeerEvent::Connected(self.session.clone()),
            RTCPeerConnectionState::Disconnected => PeerEvent::Disconnected(self.session.clone()),
            RTCPeerConnectionState::Failed => PeerEvent::Failed(self.session.clone()),
            _ => return,
        };
        let _ = self.events.send(event).await;
    }
    async fn on_data_channel(&self, dc: Arc<dyn DataChannel>) {
        let kind = match dc.label().await.as_deref() {
            Ok("control") => Channel::Control,
            Ok("input") => Channel::Input,
            Ok("pointer") => Channel::Pointer,
            Ok("clipboard") => Channel::Clipboard,
            _ => {
                let _ = dc.close().await;
                return;
            }
        };
        let bit = match kind {
            Channel::Control => 1,
            Channel::Input => 2,
            Channel::Pointer => 4,
            Channel::Clipboard => 8,
        };
        let valid = dc.negotiated().await == Ok(true)
            && dc.id() == usize::from(kind.id())
            && dc.ordered().await == Ok(kind.ordered())
            && dc.max_retransmits().await == Ok(kind.max_retransmits())
            && dc.max_packet_life_time().await == Ok(None);
        if !valid || self.channels.fetch_or(bit, Ordering::SeqCst) & bit != 0 {
            eprintln!("synthetic invalid channel configuration: {kind:?}");
            let _ = self
                .events
                .send(PeerEvent::Failed(self.session.clone()))
                .await;
            let _ = dc.close().await;
            return;
        }
        let tx = self.events.clone();
        let session = self.session.clone();
        if tx
            .send(PeerEvent::Channel {
                session: session.clone(),
                kind,
                channel: dc.clone(),
            })
            .await
            .is_err()
        {
            return;
        }
        let _ = self.tasks.spawn(async move {
            while let Some(event) = dc.poll().await {
                match event {
                    DataChannelEvent::OnMessage(message) => {
                        let limit = if kind == Channel::Clipboard {
                            MAX_CLIPBOARD_WIRE
                        } else {
                            MAX_MESSAGE
                        };
                        if !message.is_string || message.data.len() > limit {
                            eprintln!("synthetic invalid channel wire: {kind:?}");
                            let _ = tx.send(PeerEvent::Failed(session.clone())).await;
                            break;
                        }
                        let event = PeerEvent::Message {
                            session: session.clone(),
                            kind,
                            bytes: message.data.to_vec(),
                            received: Instant::now(),
                        };
                        if tx.try_send(event).is_err() {
                            let _ = tx.send(PeerEvent::Failed(session.clone())).await;
                            break;
                        }
                    }
                    DataChannelEvent::OnClose => {
                        eprintln!("synthetic channel closed: {kind:?}");
                        let _ = tx.send(PeerEvent::Failed(session.clone())).await;
                        break;
                    }
                    _ => {}
                }
            }
        });
    }
}

// Glue around the maintained GCC estimator, publishing its actual feedback-driven
// target. No locally invented bandwidth estimator or retransmission algorithm.
struct ReportingEstimator {
    inner: Gcc,
    target: Arc<AtomicU64>,
}
impl BandwidthEstimator for ReportingEstimator {
    fn on_reports(&mut self, now: Instant, reports: &[PacketReport]) {
        self.inner.on_reports(now, reports);
        self.target
            .store(self.inner.target_bitrate() as u64, Ordering::Relaxed);
    }
    fn target_bitrate(&self) -> f64 {
        self.inner.target_bitrate()
    }
    fn handle_timeout(&mut self, now: Instant) {
        self.inner.handle_timeout(now);
        self.target
            .store(self.inner.target_bitrate() as u64, Ordering::Relaxed);
    }
    fn poll_timeout(&self) -> Option<Instant> {
        self.inner.poll_timeout()
    }
    fn stats(&self) -> EstimatorStats {
        self.inner.stats()
    }
}
// The default chain consumes RTCP. Observe PLI/FIR at the application slot after
// standard interceptors have processed the feedback, without logging its body.
struct KeyframeFeedback {
    read: VecDeque<TaggedPacket>,
    write: VecDeque<TaggedPacket>,
    idr: Arc<MediaControl>,
}
impl Protocol<TaggedPacket, TaggedPacket, ()> for KeyframeFeedback {
    type Rout = TaggedPacket;
    type Wout = TaggedPacket;
    type Eout = ();
    type Error = rtc::shared::error::Error;
    type Time = Instant;
    fn handle_read(&mut self, packet: TaggedPacket) -> Result<(), Self::Error> {
        if let Packet::Rtcp(packets) = &packet.message.packet {
            if packets.iter().any(|p|p.as_any().is::<rtc::rtcp::payload_feedbacks::picture_loss_indication::PictureLossIndication>() || p.as_any().is::<rtc::rtcp::payload_feedbacks::full_intra_request::FullIntraRequest>()) {self.idr.idr.store(true,Ordering::SeqCst);}
        }
        self.read.push_back(packet);
        Ok(())
    }
    fn poll_read(&mut self) -> Option<Self::Rout> {
        self.read.pop_front()
    }
    fn handle_write(&mut self, packet: TaggedPacket) -> Result<(), Self::Error> {
        self.write.push_back(packet);
        Ok(())
    }
    fn poll_write(&mut self) -> Option<Self::Wout> {
        self.write.pop_front()
    }
}
impl Interceptor for KeyframeFeedback {
    fn bind_local_stream(&mut self, _: &StreamInfo) {}
    fn unbind_local_stream(&mut self, _: &StreamInfo) {}
    fn bind_remote_stream(&mut self, _: &StreamInfo) {}
    fn unbind_remote_stream(&mut self, _: &StreamInfo) {}
}

fn rtc_video_codec(codec: crate::codec::VideoCodec) -> RTCRtpCodec {
    RTCRtpCodec {
        mime_type: codec.mime_type().into(),
        clock_rate: 90_000,
        channels: 0,
        sdp_fmtp_line: match codec {
            crate::codec::VideoCodec::H264 => {
                "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e028".into()
            }
            // A single profile constraint exact-matches every Main-profile offer,
            // regardless of the receiver's level-id. Level/dimension limits are
            // parsed from the selected payload's fmtp after negotiation.
            crate::codec::VideoCodec::H265 => "profile-id=1".into(),
        },
        rtcp_feedback: vec![],
    }
}

fn video_payload_type(codec: crate::codec::VideoCodec) -> u8 {
    match codec {
        crate::codec::VideoCodec::H264 => 96,
        crate::codec::VideoCodec::H265 => 97,
    }
}

pub struct MediaPeer {
    pc: Arc<dyn PeerConnection>,
    control: Arc<MediaControl>,
    tasks: Arc<TaskSet>,
    gather: tokio::sync::watch::Receiver<u64>,
    track: Arc<crate::dynamic_track::DynamicVideoTrack>,
    target: Arc<AtomicU64>,
    sender: Arc<dyn webrtc::rtp_transceiver::RtpSender>,
    started: bool,
    source: Option<crate::capture::Source>,
}
impl Drop for MediaPeer {
    fn drop(&mut self) {
        self.tasks.abort();
    }
}
/// mDNS only resolves opportunistic `.local` candidates. Some Windows hosts
/// (for example, a disconnected adapter that still owns a default route)
/// reject the multicast join with `WSAEHOSTUNREACH` (10065). The RTC stack
/// treats creating that socket as mandatory whenever mDNS is not disabled, so
/// a join failure would abort every session —including the WebSocket fallback
/// path —before ICE starts. Probe the same join and disable mDNS instead.
fn multicast_dns_available() -> bool {
    const MDNS_GROUP: std::net::Ipv4Addr = std::net::Ipv4Addr::new(224, 0, 0, 251);
    std::net::UdpSocket::bind(("0.0.0.0", 0))
        .and_then(|socket| socket.join_multicast_v4(&MDNS_GROUP, &std::net::Ipv4Addr::UNSPECIFIED))
        .is_ok()
}
impl MediaPeer {
    pub async fn configure_ice(
        &self,
        servers: &[crate::contract::IceServer],
    ) -> anyhow::Result<()> {
        let configuration = RTCConfigurationBuilder::new()
            .with_ice_servers(
                servers
                    .iter()
                    .map(|s| RTCIceServer {
                        urls: s.urls.clone(),
                        username: s.username.clone(),
                        credential: s.credential.clone(),
                    })
                    .collect(),
            )
            .build();
        self.pc.set_configuration(configuration).await?;
        Ok(())
    }
    pub async fn candidate(&self, candidate: &crate::contract::IceCandidate) -> anyhow::Result<()> {
        self.pc
            .add_ice_candidate(RTCIceCandidateInit {
                candidate: candidate.candidate.clone(),
                url: None,
                sdp_mid: candidate.sdp_mid.clone(),
                sdp_mline_index: candidate.sdp_m_line_index,
                username_fragment: None,
            })
            .await?;
        Ok(())
    }
    pub async fn new(session: String, events: mpsc::Sender<PeerEvent>) -> anyhow::Result<Self> {
        Self::with_source(session, events, crate::capture::Source::Synthetic).await
    }
    pub async fn with_source(
        session: String,
        events: mpsc::Sender<PeerEvent>,
        source: crate::capture::Source,
    ) -> anyhow::Result<Self> {
        // Synthetic test peers have no native HEVC encoder. Real macOS capture
        // advertises H.265 only after VideoToolbox hardware HEVC is proven.
        let available_codecs = if matches!(&source, crate::capture::Source::Synthetic) {
            vec![crate::codec::VideoCodec::H264]
        } else {
            crate::codec::local_video_codecs()
        };
        Self::with_source_and_codecs(session, events, source, available_codecs).await
    }
    async fn with_source_and_codecs(
        session: String,
        events: mpsc::Sender<PeerEvent>,
        source: crate::capture::Source,
        available_codecs: Vec<crate::codec::VideoCodec>,
    ) -> anyhow::Result<Self> {
        let control = Arc::new(MediaControl::default());
        let tasks = Arc::new(TaskSet::new());
        let (gather_events, gather) = tokio::sync::watch::channel(0);
        let target = Arc::new(AtomicU64::new(crate::video::INITIAL_BITRATE as u64));
        let mut engine = MediaEngine::default();
        for codec in &available_codecs {
            engine.register_codec(
                RTCRtpCodecParameters {
                    rtp_codec: rtc_video_codec(*codec),
                    payload_type: video_payload_type(*codec),
                },
                RtpCodecKind::Video,
            )?;
        }
        let estimator = ReportingEstimator {
            inner: Gcc::new(
                crate::video::INITIAL_BITRATE as f64,
                100_000.0,
                crate::codec::MAX_H264_BITRATE as f64,
            ),
            target: target.clone(),
        };
        let registry = configure_congestion_control(
            Registry::new(),
            estimator,
            CongestionFeedback::Twcc,
            &mut engine,
        )?;
        let registry = register_default_interceptors(registry, &mut engine)?
            .with(
                Slot::Pacer,
                crate::pacing::GopPacer::new(control.pacing.clone()),
            )
            .with(
                Slot::from(14_000),
                KeyframeFeedback {
                    read: VecDeque::new(),
                    write: VecDeque::new(),
                    idr: control.clone(),
                },
            );
        let handler = Arc::new(Handler {
            session,
            events,
            gather: gather_events,
            tasks: tasks.clone(),
            channels: AtomicU8::new(0),
        });
        let media_bind = if matches!(source, crate::capture::Source::Synthetic) {
            "127.0.0.1:0"
        } else {
            "0.0.0.0:0"
        };
        let mut builder = PeerConnectionBuilder::new()
            .with_media_engine(engine)
            .with_interceptor_registry(registry)
            .with_data_channel_send_buffer_limit(64 * 1024)
            .with_handler(handler.clone())
            // The management bridge stays loopback. Native harness media may
            // cross the test LAN; ICE/DTLS still authenticate the negotiated peer.
            // Adapter/relay ICE servers belong to the later integration path.
            .with_udp_addrs(vec![media_bind]);
        if !multicast_dns_available() {
            eprintln!(
                "REMOTE_DESKTOP_ATTACH_TRACE phase=peer.mdns.disabled cause=multicast_join_unavailable"
            );
            builder = builder.with_setting_engine(
                SettingEngineBuilder::new()
                    .with_multicast_dns_mode(rtc::ice::mdns::MulticastDnsMode::Disabled)
                    .build(),
            );
        }
        let pc = builder.build().await?;
        // rtc 0.21.1's DCEP accept path drops incoming reliability metadata.
        // Standard out-of-band negotiation preserves the wire policy on both
        // endpoints without weakening validation or patching a dependency.
        for kind in [
            Channel::Control,
            Channel::Input,
            Channel::Pointer,
            Channel::Clipboard,
        ] {
            let dc = pc
                .create_data_channel(
                    kind.label(),
                    Some(RTCDataChannelInit {
                        ordered: kind.ordered(),
                        max_retransmits: kind.max_retransmits(),
                        negotiated: Some(kind.id()),
                        ..Default::default()
                    }),
                )
                .await?;
            handler.on_data_channel(dc).await;
        }
        let ssrc = rand::random();
        let encodings = available_codecs
            .iter()
            .map(|codec| RTCRtpEncodingParameters {
                rtp_coding_parameters: RTCRtpCodingParameters {
                    ssrc: Some(ssrc),
                    ..Default::default()
                },
                codec: rtc_video_codec(*codec),
                ..Default::default()
            })
            .collect::<Vec<_>>();
        let media_track = MediaStreamTrack::new(
            "synthetic-video".into(),
            "synthetic-stream".into(),
            "G1 synthetic".into(),
            RtpCodecKind::Video,
            encodings,
        );
        let codecs = available_codecs
            .iter()
            .map(|codec| (*codec, rtc_video_codec(*codec)))
            .collect::<Vec<_>>();
        let track = Arc::new(crate::dynamic_track::DynamicVideoTrack::new(
            Instant::now(),
            media_track,
            ssrc,
            &codecs,
        )?);
        let sender = pc.add_track(track.clone() as Arc<dyn TrackLocal>).await?;
        Ok(Self {
            pc: Arc::new(pc),
            control,
            tasks,
            gather,
            track,
            target,
            sender,
            started: false,
            source: Some(source),
        })
    }
    pub fn control(&self) -> Arc<MediaControl> {
        self.control.clone()
    }
    /// Replace the core sender's track metadata without touching the driver's
    /// bound track. The dynamic track keeps packetizers for every advertised
    /// codec; only the metadata used by SDP and interceptors must follow the
    /// selected codec.
    async fn install_sender_codec(&self, codec: crate::codec::VideoCodec) -> anyhow::Result<()> {
        let ssrc = self
            .track
            .ssrcs()
            .await
            .first()
            .copied()
            .ok_or_else(|| anyhow::anyhow!("missing SSRC"))?;
        let metadata = MediaStreamTrack::new(
            "synthetic-video".into(),
            "synthetic-stream".into(),
            "G1 synthetic".into(),
            RtpCodecKind::Video,
            vec![RTCRtpEncodingParameters {
                rtp_coding_parameters: RTCRtpCodingParameters {
                    ssrc: Some(ssrc),
                    ..Default::default()
                },
                codec: rtc_video_codec(codec),
                ..Default::default()
            }],
        );
        self.sender
            .replace_track(Arc::new(TrackLocalStaticRTP::new(metadata)))
            .await?;
        Ok(())
    }
    pub async fn answer(
        &mut self,
        sdp: String,
        fallback_active: bool,
    ) -> anyhow::Result<(String, bool)> {
        anyhow::ensure!(sdp.len() <= 512 * 1024, "SDP too large");
        let video = sdp
            .lines()
            .filter(|line| line.starts_with("m=video "))
            .count();
        let app = sdp
            .lines()
            .filter(|line| line.starts_with("m=application "))
            .count();
        anyhow::ensure!(
            video == 1 && app == 1 && sdp.lines().filter(|l| l.starts_with("m=")).count() == 2,
            "invalid media layout"
        );
        let offer = RTCSessionDescription::offer(sdp)?;
        let old = self.pc.current_remote_description().await;
        let initial = old.is_none();
        let gather_required = match old {
            Some(old) => ice_generation(&old)? != ice_generation(&offer)?,
            None => true,
        };
        let completed = *self.gather.borrow();
        // Credential rotation/network recovery is serialized at the signaling
        // boundary. A new ICE generation must explicitly arm the library's
        // rebind path before creating the answer; replacing configuration alone
        // does not prove a new allocation or candidate pair.
        if gather_required {
            self.pc.restart_ice().await?;
        }
        self.pc.set_remote_description(offer).await?;
        // The maintained stack has applied the remote offer's codec order at
        // this point. Pin the sender metadata to the codec that the answer will
        // actually select before local description starts the RTP senders, so
        // interceptor stream binding and msid describe the same format as the
        // packetizer selected by `start()`.
        let parameters = self.sender.get_parameters().await?;
        let codec = parameters
            .rtp_parameters
            .codecs
            .first()
            .ok_or_else(|| anyhow::anyhow!("missing negotiated codec"))?;
        let video_codec = crate::codec::VideoCodec::from_mime_type(&codec.rtp_codec.mime_type)
            .ok_or_else(|| anyhow::anyhow!("unsupported negotiated video codec"))?;
        self.install_sender_codec(video_codec).await?;
        let answer = self.pc.create_answer(None).await?;
        self.pc.set_local_description(answer).await?;
        let (limits, answer_fmtp) = match video_codec {
            crate::codec::VideoCodec::H264 => {
                let negotiation =
                    crate::codec::negotiate_h264_fmtp(&codec.rtp_codec.sdp_fmtp_line)?;
                (negotiation.limits, Some(negotiation.answer_fmtp))
            }
            crate::codec::VideoCodec::H265 => (
                crate::codec::negotiate_h265_fmtp(&codec.rtp_codec.sdp_fmtp_line)?,
                None,
            ),
        };
        if diagnostic_logs_enabled() {
            eprintln!(
                "desktop {} negotiated level={} max_fs={} max_mbps={} max_br={}",
                video_codec.as_str(),
                limits.level,
                limits.max_fs,
                limits.max_mbps,
                limits.max_bitrate
            );
        }
        let previous_format = *self.control.format.lock().unwrap();
        anyhow::ensure!(
            !(fallback_active
                && previous_format.is_some_and(|previous| previous.codec != video_codec)),
            "video codec cannot change while fallback is active"
        );
        let format = crate::codec::Format {
            payload_type: codec.payload_type,
            codec: video_codec,
            // WebRTC may renegotiate while fallback is active. Keep the
            // fallback codec envelope pinned so the encoder continues to emit
            // the level advertised in `fallback.configure`; a lower level is
            // still a valid subset of the SDP answer.
            limits: if fallback_active {
                previous_format.map_or(limits, |previous| previous.limits)
            } else {
                limits
            },
        };
        self.control.pacing.set_codec(video_codec);
        {
            let mut previous = self.control.format.lock().unwrap();
            if previous.is_some_and(|old| old != format) {
                // Receiver constraints/payload can change on renegotiation. Do
                // not carry queued frames or retransmissions across formats.
                self.control
                    .pacing
                    .reset_requested
                    .store(true, Ordering::SeqCst);
            }
            *previous = Some(format);
        }
        self.control.idr.store(true, Ordering::SeqCst);
        if gather_required {
            // A dead STUN/TURN endpoint must not fail negotiation: host and
            // server-reflexive candidates gathered before the deadline are
            // already usable on a LAN. If none are usable the browser reports
            // ICE failure and selects the WebSocket fallback. Returning the
            // partial local description keeps the session alive for fallback.
            // The actor is serialized: a long gather wait also blocks the
            // fallback attach events that are already queued behind the offer.
            // Bound the initial negotiation so progressive fallback can start
            // near the head-start deadline. Host/srflx candidates are normally
            // available in well under this window; a black-holed TURN endpoint
            // must not delay the first fallback frame by seconds.
            let timeout = if fallback_active {
                Duration::from_millis(300)
            } else if initial {
                Duration::from_millis(500)
            } else {
                Duration::from_secs(5)
            };
            let gathered = tokio::time::timeout(
                timeout,
                self.gather.wait_for(|generation| *generation > completed),
            )
            .await;
            if let Ok(result) = gathered {
                result?;
            }
        }
        let mut answer = self
            .pc
            .local_description()
            .await
            .ok_or_else(|| anyhow::anyhow!("missing answer"))?
            .sdp;
        // rtc validates set_local_description against its own generated answer,
        // so keep that internal description intact and rewrite only the wire SDP.
        // The encoder uses the negotiated limits captured above.
        if let Some(answer_fmtp) = answer_fmtp {
            answer = crate::codec::rewrite_h264_answer_fmtp_for_payload(
                &answer,
                &codec.payload_type.to_string(),
                &answer_fmtp,
            )?;
        }
        Ok((answer, gather_required))
    }
    pub fn metrics(&self) -> crate::contract::MediaMetrics {
        let pacing = &self.control.pacing;
        crate::contract::MediaMetrics {
            encoder: self.control.encoder_name.lock().unwrap().map(str::to_owned),
            estimated_bitrate: self.target.load(Ordering::Relaxed),
            paced_bitrate: pacing.target_bitrate.load(Ordering::Relaxed),
            queued_bytes: pacing.queued_bytes.load(Ordering::Relaxed),
            max_queued_bytes: pacing.max_queued_bytes.load(Ordering::Relaxed),
            queue_resets: pacing.resets.load(Ordering::Relaxed),
            frame_budget_drops: self.control.frame_budget_drops.load(Ordering::Relaxed),
            frames_sent: self.control.frames_sent.load(Ordering::Relaxed),
            keyframes_sent: self.control.keyframes_sent.load(Ordering::Relaxed),
            encoded_width: self.control.encoded_width.load(Ordering::Relaxed),
            encoded_height: self.control.encoded_height.load(Ordering::Relaxed),
            encoded_fps: self.control.encoded_fps.load(Ordering::Relaxed),
        }
    }
    pub async fn clipboard_supported(&self, session: &str) -> bool {
        let Some(sctp) = self.pc.sctp().await else {
            eprintln!(
                "REMOTE_DESKTOP_CLIPBOARD_TRACE phase=negotiate session={session} sctp=false"
            );
            return false;
        };
        let limit = sctp.max_message_size().await.ok();
        eprintln!("REMOTE_DESKTOP_CLIPBOARD_TRACE phase=negotiate session={session} sctp=true maxMessageBytes={limit:?} requiredBytes={MAX_CLIPBOARD_WIRE}");
        limit.is_some_and(|size| size as usize >= MAX_CLIPBOARD_WIRE)
    }
    pub async fn start(
        &mut self,
        session: String,
        events: mpsc::Sender<PeerEvent>,
    ) -> anyhow::Result<()> {
        if self.started {
            return Ok(());
        }
        self.started = true;
        let mut source = self
            .source
            .take()
            .ok_or_else(|| anyhow::anyhow!("missing capture source"))?;
        let control = self.control.clone();
        let track = self.track.clone();
        let target = self.target.clone();
        if !self.tasks.spawn(async move {
            let mut index = 0;
            let mut capture_size = source.capture_dimensions();
            let mut encoder_name = "uninitialized";
            let result = async {
                let mut format = control
                    .format
                    .lock()
                    .unwrap()
                    .ok_or_else(|| anyhow::anyhow!("missing negotiated format"))
                    .context(MediaStage("format"))?;
                let policy = if matches!(&source, crate::capture::Source::Synthetic) {
                    crate::encoder::Policy::Software
                } else {
                    crate::encoder::Policy::Automatic
                };
                let mut encoder = crate::encoder::Encoder::new(
                    crate::video::INITIAL_BITRATE,
                    format.limits,
                    0,
                    policy,
                    format.codec,
                ).context(MediaStage("encoder.init"))?;
                encoder_name = if encoder.is_software() { encoder.name() } else { "automatic" };
                let mut previous_sample = Instant::now();
                let mut frame_pressure = crate::video::FramePressure::default();
                let mut observed_pacing_resets =
                    control.pacing.resets.load(Ordering::Relaxed);
                let mut observed_budget_drops =
                    control.frame_budget_drops.load(Ordering::Relaxed);
                let mut quality = crate::video::SoftwareQuality::default();
                let mut last_rate = Instant::now();
                let process_start = Instant::now();
                let mut fallback_frame_id = 0u32;
                let mut geometry = source.geometry();
                let mut pointer_mapping = source.pointer_mapping();
                let mut geometry_unstable = None;
                let mut next_geometry_probe = Instant::now();
                let mut resolution = control.resolution_limit();
                let mut frame_rate = control.frame_rate_limit();
                let mut budget = select_budget(
                    capture_size,
                    crate::video::INITIAL_BITRATE,
                    format.limits,
                    resolution,
                    frame_rate,
                    encoder.is_software(),
                );
                let mut ticker = tokio::time::interval(budget.frame_time());
                ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                // One frame may sit between capture and encode so the software
                // encoder overlaps the next frame's VRAM->RAM copy.
                #[cfg(not(target_os = "macos"))]
                let mut pending: Option<PendingFrame> = None;
                #[cfg(target_os = "windows")]
                let mut pending_capture: Option<PendingCapture> = None;
                #[cfg(target_os = "windows")]
                let mut converter_owner: Option<crate::video::BgraConverter> =
                    Some(crate::video::BgraConverter::new());
                // A desktop switch (UAC secure desktop, session lock) can make
                // native capture fail without invalidating the peer.
                let mut capture_suspension = CaptureSuspension::new();
                loop {
                    if control.paused.load(Ordering::SeqCst) {
                        let (next, result) = tokio::task::spawn_blocking(move || {
                            let result = source.pause();
                            (source, result)
                        })
                        .await.context(MediaStage("pause.worker"))?;
                        source = next;
                        result.context(MediaStage("pause"))?;
                        #[cfg(not(target_os = "macos"))]
                        {
                            pending = None;
                            #[cfg(target_os = "windows")]
                            {
                                pending_capture = None;
                            }
                        }
                        control.wake.notified().await;
                        continue;
                    }
                    ticker.tick().await;
                    if control.paused.load(Ordering::SeqCst) {
                        continue;
                    }
                    // Retry a suspended capture on a fixed interval instead of
                    // recreating a native stream that is still switching.
                    let skip_capture = capture_suspension.should_skip(Instant::now());

                    let probe_now = Instant::now();
                    let mut refreshed = Ok(geometry);
                    if probe_now >= next_geometry_probe {
                        next_geometry_probe = probe_now + GEOMETRY_PROBE_INTERVAL;
                        let requested_precision = control.capture_precision();
                        let (next_source, precision_changed, next_refreshed, next_capture_size) =
                            tokio::task::spawn_blocking(move || {
                                let precision_changed = source
                                    .set_capture_precision(requested_precision)
                                    .unwrap_or(false);
                                let refreshed = source.refresh_geometry();
                                let capture_size = source.capture_dimensions();
                                (source, precision_changed, refreshed, capture_size)
                            })
                            .await.context(MediaStage("geometry.worker"))?;
                        source = next_source;
                        if precision_changed || next_capture_size != capture_size {
                            frame_pressure = crate::video::FramePressure::default();
                            control.idr.store(true, Ordering::SeqCst);
                        }
                        capture_size = next_capture_size;
                        refreshed = next_refreshed;
                    }
                    let refreshed = match refreshed {
                        Err(error) if transient_capture_error(&error) => {
                            if capture_suspension.record_failure(Instant::now()) {
                                let cause = transient_capture_cause(&error);
                                events
                                    .send(PeerEvent::CaptureSuspended {
                                        session: session.clone(),
                                        cause,
                                    })
                                    .await?;
                            }
                            geometry
                        }
                        Ok(g) => {
                            geometry_unstable = None;
                            g
                        }
                        Err(error)
                            if error.downcast_ref::<crate::error::BackendError>()
                                == Some(&crate::error::BackendError::GeometryChanged) =>
                        {
                            let since = geometry_unstable.get_or_insert_with(Instant::now);
                            if since.elapsed() >= Duration::from_secs(2) {
                                return Err(error.context(MediaStage("geometry.unstable")));
                            }
                            let (acknowledged, wait) = tokio::sync::oneshot::channel();
                            events
                                .send(PeerEvent::GeometryUnstable {
                                    session: session.clone(),
                                    acknowledged,
                                })
                                .await?;
                            tokio::time::timeout(Duration::from_secs(2), wait).await
                                .context(MediaStage("geometry.timeout"))?.context(MediaStage("geometry.ack"))?;
                            continue;
                        }
                        Err(error) => return Err(error.context(MediaStage("geometry.refresh"))),
                    };
                    if refreshed != geometry {
                        eprintln!(
                            "REMOTE_DESKTOP_GEOMETRY_TRACE phase=media.detected session={session} from={geometry:?} to={refreshed:?}"
                        );
                        // Do not capture/encode the replacement geometry before
                        // the actor releases the old epoch and publishes authority.
                        let (acknowledged, wait) = tokio::sync::oneshot::channel();
                        events
                            .send(PeerEvent::GeometryChanged {
                                session: session.clone(),
                                geometry: refreshed,
                                acknowledged,
                            })
                            .await?;
                        let acknowledged = tokio::time::timeout(Duration::from_secs(2), wait).await;
                        match &acknowledged {
                            Ok(Ok(true)) => eprintln!(
                                "REMOTE_DESKTOP_GEOMETRY_TRACE phase=media.ack session={session} acknowledged=true"
                            ),
                            Ok(Ok(false)) => eprintln!(
                                "REMOTE_DESKTOP_GEOMETRY_TRACE phase=media.ack session={session} acknowledged=false"
                            ),
                            Ok(Err(error)) => eprintln!(
                                "REMOTE_DESKTOP_GEOMETRY_TRACE phase=media.ack session={session} result=cancelled error={error}"
                            ),
                            Err(_) => eprintln!(
                                "REMOTE_DESKTOP_GEOMETRY_TRACE phase=media.ack session={session} result=timeout"
                            ),
                        }
                        if !acknowledged.context(MediaStage("geometry.timeout"))?.context(MediaStage("geometry.ack"))? {
                            continue;
                        }
                        geometry = refreshed;
                        control.pacing.request_idr.store(true, Ordering::SeqCst);
                        control.idr.store(true, Ordering::SeqCst);
                    }
                    let next_format = control
                        .format
                        .lock()
                        .unwrap()
                        .ok_or_else(|| anyhow::anyhow!("missing negotiated format"))
                        .context(MediaStage("format"))?;
                    let min_qp = quality.floor(Instant::now());
                    if next_format != format || min_qp != encoder.min_qp() {
                        format = next_format;
                        encoder.reconfigure(
                            encoder.bitrate(),
                            format.limits,
                            min_qp,
                            format.codec,
                        ).context(MediaStage("encoder.reconfigure"))?;
                        control.idr.store(true, Ordering::SeqCst);
                    }
                    let idr = control.idr.swap(false, Ordering::SeqCst)
                        | control.pacing.request_idr.swap(false, Ordering::SeqCst);
                    let fallback = control.fallback_sender();
                    let max_bitrate = if fallback.is_some() {
                        format
                            .limits
                            .max_bitrate
                            .min(crate::video::FALLBACK_MAX_BITRATE)
                    } else {
                        format.limits.max_bitrate
                    };
                    let desired = (target.load(Ordering::Relaxed) as u32).clamp(1, max_bitrate);
                    if last_rate.elapsed() >= Duration::from_secs(1)
                        && encoder.bitrate().abs_diff(desired) > encoder.bitrate() / 5
                    {
                        encoder.reconfigure(desired, format.limits, min_qp, format.codec)
                            .context(MediaStage("encoder.bitrate"))?;
                        last_rate = Instant::now();
                    }
                    let next_resolution = control.resolution_limit();
                    let next_frame_rate = control.frame_rate_limit();
                    if next_resolution != resolution || next_frame_rate != frame_rate {
                        resolution = next_resolution;
                        frame_rate = next_frame_rate;
                        frame_pressure = crate::video::FramePressure::default();
                        observed_pacing_resets =
                            control.pacing.resets.load(Ordering::Relaxed);
                        observed_budget_drops =
                            control.frame_budget_drops.load(Ordering::Relaxed);
                        control.idr.store(true, Ordering::SeqCst);
                    }
                    let pacing_resets = control.pacing.resets.load(Ordering::Relaxed);
                    let budget_drops = control.frame_budget_drops.load(Ordering::Relaxed);
                    if pacing_resets != observed_pacing_resets
                        || budget_drops != observed_budget_drops
                    {
                        frame_pressure.note_congestion(Instant::now());
                        observed_pacing_resets = pacing_resets;
                        observed_budget_drops = budget_drops;
                    }
                    let next_budget = frame_pressure.fit(
                        select_budget(
                            capture_size,
                            desired,
                            format.limits,
                            resolution,
                            frame_rate,
                            encoder.is_software(),
                        ),
                        desired,
                        Instant::now(),
                    );
                    if next_budget != budget {
                        budget = next_budget;
                        ticker = tokio::time::interval(budget.frame_time());
                        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                        control.idr.store(true, Ordering::SeqCst);
                    }
                    control
                        .encoded_width
                        .store(budget.width as u64, Ordering::Relaxed);
                    control
                        .encoded_height
                        .store(budget.height as u64, Ordering::Relaxed);
                    control
                        .encoded_fps
                        .store(budget.fps as u64, Ordering::Relaxed);
                    let input = control.input.lock().unwrap().clone();
                    index += 1;
                    #[allow(unused_assignments)]
                    let mut encoded_budget = budget;
                    #[allow(unused_assignments)]
                    let mut encoded_bitrate = desired;
                    // Linux combines readback/convert in one stage; macOS keeps
                    // one worker for the zero-copy VideoToolbox handoff.
                    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
                    let encoded = {
                        let mut encoder_owner = Some(encoder);
                        let mut encoding = None;
                        if let Some(pending_frame) = pending.take() {
                            let frame_budget = pending_frame.budget;
                            let frame_bitrate = pending_frame.bitrate;
                            let mut owner = encoder_owner.take().expect("encoder owner");
                            let task = tokio::task::spawn_blocking(move || {
                                let result = owner.encode(
                                    pending_frame.frame,
                                    frame_budget,
                                    pending_frame.idr,
                                );
                                (owner, result)
                            });
                            encoding = Some((task, frame_budget, frame_bitrate));
                        }
                        let captured = tokio::task::spawn_blocking(move || {
                            let result = if skip_capture {
                                Ok(None)
                            } else {
                                source.frame(index, &input, idr, budget)
                            };
                            (source, result)
                        });
                        let (next_source, captured) = captured.await?;
                        source = next_source;
                        let captured = match captured {
                            Ok(captured) => {
                                if capture_suspension.record_capture(captured.is_some()) {
                                    events
                                        .send(PeerEvent::CaptureResumed {
                                            session: session.clone(),
                                        })
                                        .await?;
                                }
                                captured
                            }
                            Err(error) if transient_capture_error(&error) => {
                                if capture_suspension.record_failure(Instant::now()) {
                                    let cause = transient_capture_cause(&error);
                                    events
                                        .send(PeerEvent::CaptureSuspended {
                                            session: session.clone(),
                                            cause,
                                        })
                                        .await?;
                                }
                                let _ = source.pause();
                                pending = None;
                                control.idr.store(true, Ordering::SeqCst);
                                None
                            }
                            Err(error) => return Err(error),
                        };
                        let (next_encoder, frame_budget, frame_bitrate, encoded) = match encoding {
                            Some((task, frame_budget, frame_bitrate)) => {
                                let (next_encoder, encoded) = task.await?;
                                (next_encoder, frame_budget, frame_bitrate, encoded)
                            }
                            None => (
                                encoder_owner.take().expect("encoder owner"),
                                budget,
                                desired,
                                Ok(None),
                            ),
                        };
                        encoder = next_encoder;
                        encoded_budget = frame_budget;
                        encoded_bitrate = frame_bitrate;
                        match captured {
                            Some(frame) => {
                                pending = Some(PendingFrame {
                                    frame,
                                    budget,
                                    idr,
                                    bitrate: desired,
                                });
                            }
                            None => {
                                if idr {
                                    control.idr.store(true, Ordering::SeqCst);
                                }
                            }
                        }
                        encoded?
                    };
                    // Windows retains native GPU surfaces through these bounded
                    // slots. Hardware encoding performs GPU scaling/conversion;
                    // software fallback overlaps readback, CPU conversion and
                    // encoding instead. Each slot holds at most one frame.
                    #[cfg(target_os = "windows")]
                    let encoded = {
                        let gpu_capture = !encoder.is_software();
                        let mut encoder_owner = Some(encoder);
                        let mut encoding = None;
                        if let Some(pending_frame) = pending.take() {
                            let frame_budget = pending_frame.budget;
                            let frame_bitrate = pending_frame.bitrate;
                            let mut owner = encoder_owner.take().expect("encoder owner");
                            let task = tokio::task::spawn_blocking(move || {
                                let result = owner.encode(
                                    pending_frame.frame,
                                    frame_budget,
                                    pending_frame.idr,
                                );
                                (owner, result)
                            });
                            encoding = Some((task, frame_budget, frame_bitrate));
                        }
                        let mut converting = None;
                        if let Some(pending_capture) = pending_capture.take() {
                            let mut converter = converter_owner.take().expect("converter owner");
                            converting = Some(tokio::task::spawn_blocking(move || {
                                let frame_budget = pending_capture.budget;
                                let frame_idr = pending_capture.idr;
                                let frame_bitrate = pending_capture.bitrate;
                                let result = match pending_capture.frame {
                                    crate::capture::CapturedFrame::Native(raw) => converter
                                        .convert(raw, frame_budget)
                                        .map(crate::video::Frame::I420),
                                    crate::capture::CapturedFrame::Ready(frame) => Ok(frame),
                                };
                                (frame_budget, frame_idr, frame_bitrate, result, converter)
                            }));
                        }
                        let captured = tokio::task::spawn_blocking(move || {
                            let result = if skip_capture {
                                Ok(None)
                            } else {
                                source.capture_stage(index, &input, idr, budget, gpu_capture)
                            };
                            (source, result)
                        });
                        let (next_source, captured) = captured.await?;
                        source = next_source;
                        let captured = match captured {
                            Ok(captured) => {
                                if capture_suspension.record_capture(captured.is_some()) {
                                    events
                                        .send(PeerEvent::CaptureResumed {
                                            session: session.clone(),
                                        })
                                        .await?;
                                }
                                captured
                            }
                            Err(error) if transient_capture_error(&error) => {
                                if capture_suspension.record_failure(Instant::now()) {
                                    let cause = transient_capture_cause(&error);
                                    events
                                        .send(PeerEvent::CaptureSuspended {
                                            session: session.clone(),
                                            cause,
                                        })
                                        .await?;
                                }
                                let _ = source.pause();
                                pending = None;
                                pending_capture = None;
                                control.idr.store(true, Ordering::SeqCst);
                                None
                            }
                            Err(error) => return Err(error),
                        };
                        if let Some(task) = converting {
                            let (frame_budget, frame_idr, frame_bitrate, frame, converter) =
                                task.await?;
                            converter_owner = Some(converter);
                            pending = Some(PendingFrame {
                                frame: frame?,
                                budget: frame_budget,
                                idr: frame_idr,
                                bitrate: frame_bitrate,
                            });
                        }
                        let (next_encoder, frame_budget, frame_bitrate, encoded) = match encoding {
                            Some((task, frame_budget, frame_bitrate)) => {
                                let (next_encoder, encoded) = task.await?;
                                (next_encoder, frame_budget, frame_bitrate, encoded)
                            }
                            None => (
                                encoder_owner.take().expect("encoder owner"),
                                budget,
                                desired,
                                Ok(None),
                            ),
                        };
                        encoder = next_encoder;
                        encoded_budget = frame_budget;
                        encoded_bitrate = frame_bitrate;
                        match captured {
                            Some(frame) => {
                                pending_capture = Some(PendingCapture {
                                    frame,
                                    budget,
                                    idr,
                                    bitrate: desired,
                                });
                            }
                            None => {
                                if idr {
                                    control.idr.store(true, Ordering::SeqCst);
                                }
                            }
                        }
                        encoded?
                    };
                    #[cfg(target_os = "macos")]
                    let encoded = {
                        let (next, next_source, frame) = tokio::task::spawn_blocking(move || {
                            let result = (|| -> anyhow::Result<_> {
                                if skip_capture {
                                    return Ok(None);
                                }
                                let Some(frame) = source.frame(index, &input, idr, budget).context(MediaStage("capture.frame"))? else {
                                    return Ok(None);
                                };
                                encoder.encode(frame, budget, idr)
                            })();
                            (encoder, source, result)
                        })
                        .await.context(MediaStage("frame.worker"))?;
                        encoder = next;
                        encoder_name = encoder.name();
                        source = next_source;
                        let frame = match frame {
                            Ok(frame) => {
                                if capture_suspension.record_capture(frame.is_some()) {
                                    events
                                        .send(PeerEvent::CaptureResumed {
                                            session: session.clone(),
                                        })
                                        .await?;
                                }
                                frame
                            }
                            Err(error) if transient_capture_error(&error) => {
                                if capture_suspension.record_failure(Instant::now()) {
                                    let cause = transient_capture_cause(&error);
                                    events
                                        .send(PeerEvent::CaptureSuspended {
                                            session: session.clone(),
                                            cause,
                                        })
                                        .await?;
                                }
                                let _ = source.pause();
                                control.idr.store(true, Ordering::SeqCst);
                                None
                            }
                            Err(error) if error.is::<MediaStage>() => return Err(error),
                            Err(error) => return Err(error.context(MediaStage("encode"))),
                        };
                        if frame.is_none() && idr {
                            control.idr.store(true, Ordering::SeqCst);
                        }
                        frame
                    };
                    encoder_name = encoder.name();
                    *control.encoder_name.lock().unwrap() = Some(encoder_name);
                    if let Some(next_pointer_mapping) = source.pointer_mapping() {
                        if pointer_mapping != Some(next_pointer_mapping) {
                            pointer_mapping = Some(next_pointer_mapping);
                            events
                                .send(PeerEvent::PointerMapping {
                                    session: session.clone(),
                                    mapping: next_pointer_mapping,
                                })
                                .await?;
                        }
                    }
                    let Some(mut frame) = encoded else {
                        continue;
                    };
                    if !crate::video::FramePressure::fits_frame(
                        frame.annex_b.len(),
                        encoded_bitrate,
                        frame.keyframe,
                    ) && encoder.is_software()
                        && quality.reject(Instant::now())
                    {
                        control.frame_budget_drops.fetch_add(1, Ordering::Relaxed);
                        control.idr.store(true, Ordering::SeqCst);
                        continue;
                    }
                    if !frame_pressure.admit(
                        frame.annex_b.len(),
                        encoded_budget,
                        encoded_bitrate,
                        Instant::now(),
                        frame.keyframe,
                    )? {
                        control.frame_budget_drops.fetch_add(1, Ordering::Relaxed);
                        // This frame was encoded but not sent. No dependent P
                        // frame may follow it: resize and restart with fresh IDR.
                        control.idr.store(true, Ordering::SeqCst);
                        continue;
                    }
                    frame.duration = Duration::ZERO;
                    if control.paused.load(Ordering::SeqCst)
                        || *control.format.lock().unwrap() != Some(format)
                    {
                        control.idr.store(true, Ordering::SeqCst);
                        continue;
                    }
                    let keyframe = frame.keyframe;
                    let encoded_bytes = frame.annex_b.len();
                    let frame_data = Bytes::from(frame.annex_b);
                    let fallback_path = fallback.is_some();
                    let mut delivered = false;
                    if let Some(fallback) = fallback {
                        fallback_frame_id = fallback_frame_id.wrapping_add(1).max(1);
                        let encoded = remote_desktop_protocol::fallback::EncodedFrame {
                            frame_id: fallback_frame_id,
                            timestamp_us: process_start.elapsed().as_micros() as u64,
                            keyframe,
                            width: encoded_budget.width,
                            height: encoded_budget.height,
                            fps: encoded_budget.fps,
                            bitrate: encoded_bitrate,
                            // Keep the same encoded frame available for the
                            // background WebRTC track. Progressive fallback is
                            // an upgrade path, not an exclusive transport.
                            data: frame_data.clone(),
                        };
                        match fallback.try_send(encoded) {
                            Ok(()) => {
                                delivered = true;
                            }
                            Err(mpsc::error::TrySendError::Full(_)) => {
                                control.frame_budget_drops.fetch_add(1, Ordering::Relaxed);
                                control.idr.store(true, Ordering::SeqCst);
                            }
                            Err(mpsc::error::TrySendError::Closed(_)) => {
                                control.set_fallback(None);
                            }
                        }
                    }
                    // While fallback owns the foreground path and WebRTC is not
                    // connected, do not spend frame time in the RTP sender. Keep
                    // the sample clock current so promotion starts with a small
                    // gap instead of collapsing fallback seconds into one frame.
                    if !fallback_path || control.webrtc_ready.load(Ordering::SeqCst) {
                        // A timed-out write can have emitted part of a GOP. Terminate
                        // this diagnostic peer rather than send dependent frames after it.
                        let sample_time = Instant::now();
                        let gap = sample_time.saturating_duration_since(previous_sample);
                        previous_sample = sample_time;
                        let track_result =
                            tokio::time::timeout(Duration::from_millis(100), async {
                                // XDamage/paused capture is sparse. Advance the packetizer's
                                // RTP clock before this frame so wall time does not collapse
                                // into one nominal frame and Chrome builds playout delay.
                                track
                                    .write_sample_with_gap(
                                        format.codec,
                                        format.payload_type,
                                        gap,
                                        &Sample {
                                            data: frame_data,
                                            duration: Duration::ZERO,
                                            ..Sample::new(sample_time)
                                        },
                                        &[],
                                    )
                                    .await
                            })
                            .await;
                        match track_result {
                            Ok(Ok(())) => delivered = true,
                            Ok(Err(error)) if !fallback_path => return Err(anyhow::Error::from(error).context(MediaStage("webrtc.write"))),
                            Ok(Err(_)) => {}
                            Err(_) if !fallback_path => {
                                return Err(anyhow::anyhow!("WebRTC sample write timed out").context(MediaStage("webrtc.timeout")));
                            }
                            Err(_) => {}
                        }
                    } else {
                        previous_sample = Instant::now();
                    }
                    if !delivered {
                        continue;
                    }
                    control.frames_sent.fetch_add(1, Ordering::Relaxed);
                    if keyframe {
                        quality.observe_keyframe(encoded_bytes, desired);
                        control.keyframes_sent.fetch_add(1, Ordering::Relaxed);
                    }
                }
                #[allow(unreachable_code)]
                Ok::<(), anyhow::Error>(())
            }
            .await;
            if let Err(error) = result {
                // Only typed adapter codes cross the media boundary. Native
                // library errors can contain titles, paths or device details.
                let cause = crate::error::BackendError::from_error(&error);
                let stage = error.downcast_ref::<MediaStage>().map_or("media", |stage| stage.0);
                eprintln!("REMOTE_DESKTOP_MEDIA_FAILED session={session} stage={stage} cause={cause} typed={} frame={index} capture={}x{} budget={}x{} encoder={encoder_name} codec={:?} paused={}",
                    error.is::<crate::error::BackendError>(), capture_size.0, capture_size.1,
                    control.encoded_width.load(Ordering::Relaxed), control.encoded_height.load(Ordering::Relaxed),
                    control.video_codec(), control.paused.load(Ordering::SeqCst));
                let _ = events
                    .send(PeerEvent::BackendFailed { session, cause })
                    .await;
            }
        }) {
            anyhow::bail!("media peer is closing");
        }
        Ok(())
    }
    pub async fn close(self) {
        self.control.pause(true);
        self.tasks.shutdown().await;
        let _ = tokio::time::timeout(Duration::from_secs(5), self.pc.close()).await;
    }
}

fn diagnostic_logs_enabled() -> bool {
    std::env::var("TASK_HANDOFF_DIAGNOSTIC_LOGS")
        .ok()
        .is_some_and(|value| {
            matches!(
                value.trim().to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            )
        })
}

/// Effective ICE credentials per media section, parsed by the maintained SDP
/// library. Never log this value: it belongs only to this peer's transport.
fn ice_generation(description: &RTCSessionDescription) -> anyhow::Result<Vec<(String, String)>> {
    let parsed = description.unmarshal()?;
    parsed
        .media_descriptions
        .iter()
        .map(|media| {
            let attribute = |name: &str| {
                media
                    .attributes
                    .iter()
                    .chain(parsed.attributes.iter())
                    .find(|a| a.key == name)
                    .and_then(|a| a.value.clone())
                    .ok_or_else(|| anyhow::anyhow!("missing ICE credentials"))
            };
            Ok((attribute("ice-ufrag")?, attribute("ice-pwd")?))
        })
        .collect()
}

#[cfg(test)]
mod capture_suspension_tests {
    use super::*;

    #[test]
    fn media_stage_preserves_typed_capture_recovery_and_public_code() {
        use crate::error::BackendError;
        let error =
            anyhow::Error::new(BackendError::CaptureFailed).context(MediaStage("capture.frame"));
        assert!(transient_capture_error(&error));
        assert_eq!(
            BackendError::from_error(&error),
            BackendError::CaptureFailed
        );
        assert_eq!(
            error.downcast_ref::<MediaStage>().unwrap().0,
            "capture.frame"
        );
        let conversion = anyhow::anyhow!("private details").context(MediaStage("convert.i420"));
        assert!(!transient_capture_error(&conversion));
        assert_eq!(
            BackendError::from_error(&conversion),
            BackendError::CaptureUnavailable
        );
        assert_eq!(conversion.to_string(), "convert.i420");
    }

    #[test]
    fn repeated_failures_rearm_the_retry_window() {
        let started = Instant::now();
        let mut suspension = CaptureSuspension::new();

        assert!(!suspension.should_skip(started));
        assert!(suspension.record_failure(started));
        assert!(suspension.should_skip(started + CAPTURE_RETRY - Duration::from_millis(1)));

        let retry = started + CAPTURE_RETRY;
        assert!(!suspension.record_failure(retry));
        // The second failure must schedule another retry window. Before the
        // fix this remained expired and retried once per frame.
        assert!(suspension.should_skip(retry + Duration::from_millis(1)));
        assert!(!suspension.should_skip(retry + CAPTURE_RETRY));
    }

    #[test]
    fn an_empty_capture_does_not_end_suspension() {
        let started = Instant::now();
        let mut suspension = CaptureSuspension::new();
        assert!(suspension.record_failure(started));

        assert!(!suspension.record_capture(false));
        assert!(suspension.should_skip(started + Duration::from_millis(1)));
        assert!(suspension.record_capture(true));
        assert!(!suspension.record_capture(true));
    }
}

#[cfg(test)]
mod task_set_tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    struct DropProbe(Arc<AtomicUsize>);

    impl Drop for DropProbe {
        fn drop(&mut self) {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }

    #[tokio::test]
    async fn shutdown_reaps_aborted_tasks_and_rejects_new_work() {
        let drops = Arc::new(AtomicUsize::new(0));
        let tasks = TaskSet::new();
        let probe = DropProbe(drops.clone());
        assert!(tasks.spawn(async move {
            let _probe = probe;
            std::future::pending::<()>().await;
        }));

        tasks.shutdown().await;

        assert!(tasks.is_empty());
        assert_eq!(drops.load(Ordering::SeqCst), 1);
        assert!(!tasks.spawn(async {}));
    }
}

#[cfg(test)]
mod negotiation_tests {
    use super::*;
    use crate::codec::VideoCodec;

    struct OfferHandler;

    #[async_trait::async_trait]
    impl PeerConnectionEventHandler for OfferHandler {}

    async fn offer_with_codecs_and_payloads(codecs: &[(VideoCodec, u8)]) -> anyhow::Result<String> {
        let mut media = MediaEngine::default();
        for (codec, payload_type) in codecs {
            media.register_codec(
                RTCRtpCodecParameters {
                    rtp_codec: rtc_video_codec(*codec),
                    payload_type: *payload_type,
                },
                RtpCodecKind::Video,
            )?;
        }
        let peer = PeerConnectionBuilder::new()
            .with_media_engine(media)
            .with_handler(Arc::new(OfferHandler))
            .with_udp_addrs(vec!["127.0.0.1:0"])
            .with_setting_engine(
                SettingEngineBuilder::new()
                    .with_multicast_dns_mode(rtc::ice::mdns::MulticastDnsMode::Disabled)
                    .build(),
            )
            .build()
            .await?;
        peer.add_transceiver_from_kind(RtpCodecKind::Video, None)
            .await?;
        peer.create_data_channel("control", None).await?;
        let offer = peer.create_offer(None).await?;
        peer.set_local_description(offer.clone()).await?;
        Ok(offer.sdp)
    }

    fn answer_video_codec(answer: &str) -> String {
        let video = answer
            .lines()
            .find(|line| line.starts_with("m=video "))
            .expect("answer video section");
        let payload = video.split_whitespace().nth(3).expect("video payload");
        let rtpmap = format!("a=rtpmap:{payload} ");
        answer
            .lines()
            .find_map(|line| line.strip_prefix(&rtpmap))
            .expect("video rtpmap")
            .split('/')
            .next()
            .expect("codec name")
            .to_ascii_uppercase()
    }

    fn answer_video_payload_type(answer: &str) -> u8 {
        answer
            .lines()
            .find(|line| line.starts_with("m=video "))
            .and_then(|line| line.split_whitespace().nth(3))
            .and_then(|payload| payload.parse().ok())
            .expect("answer video payload type")
    }

    async fn negotiated_peer(
        codecs: &[VideoCodec],
        offered: &[VideoCodec],
    ) -> anyhow::Result<(MediaPeer, String)> {
        let offered = offered
            .iter()
            .map(|codec| (*codec, video_payload_type(*codec)))
            .collect::<Vec<_>>();
        negotiated_peer_with_payloads(codecs, &offered).await
    }

    async fn negotiated_peer_with_payloads(
        codecs: &[VideoCodec],
        offered: &[(VideoCodec, u8)],
    ) -> anyhow::Result<(MediaPeer, String)> {
        let (events, _receiver) = mpsc::channel(8);
        let mut peer = MediaPeer::with_source_and_codecs(
            "negotiation".into(),
            events,
            crate::capture::Source::Synthetic,
            codecs.to_vec(),
        )
        .await?;
        let (answer, _) = peer
            .answer(offer_with_codecs_and_payloads(offered).await?, false)
            .await?;
        Ok((peer, answer))
    }

    #[tokio::test]
    async fn h265_only_offer_selects_h265() -> anyhow::Result<()> {
        // Chrome advertises HEVC with a dynamic payload such as 49, not the
        // local media-engine preference. The answer and RTP sender must keep
        // the remote payload so the receiver accepts every packet.
        let (peer, answer) = negotiated_peer_with_payloads(
            &[VideoCodec::H265, VideoCodec::H264],
            &[(VideoCodec::H265, 49)],
        )
        .await?;
        assert_eq!(peer.control().video_codec(), VideoCodec::H265);
        assert_eq!(answer_video_codec(&answer), "H265");
        assert_eq!(
            peer.control.format.lock().unwrap().unwrap().payload_type,
            answer_video_payload_type(&answer),
            "sender payload type must match the answer"
        );
        assert!(peer.track.supports_codec(VideoCodec::H265));
        assert!(!answer.contains(" H264/90000"));
        Ok(())
    }

    #[tokio::test]
    async fn offer_order_selects_h265_when_hevc_is_preferred() -> anyhow::Result<()> {
        let (peer, answer) = negotiated_peer(
            &[VideoCodec::H265, VideoCodec::H264],
            &[VideoCodec::H265, VideoCodec::H264],
        )
        .await?;
        assert_eq!(peer.control().video_codec(), VideoCodec::H265);
        assert_eq!(answer_video_codec(&answer), "H265");
        let parameters = peer.sender.get_parameters().await?;
        assert_eq!(
            parameters
                .rtp_parameters
                .codecs
                .first()
                .map(|codec| codec.rtp_codec.mime_type.as_str()),
            Some("video/H265")
        );
        Ok(())
    }

    #[tokio::test]
    async fn h264_only_offer_falls_back_to_h264() -> anyhow::Result<()> {
        let (peer, answer) =
            negotiated_peer(&[VideoCodec::H265, VideoCodec::H264], &[VideoCodec::H264]).await?;
        assert_eq!(peer.control().video_codec(), VideoCodec::H264);
        assert_eq!(answer_video_codec(&answer), "H264");
        assert!(peer.track.supports_codec(VideoCodec::H264));
        assert!(!answer.contains(" H265/90000"));
        Ok(())
    }

    #[tokio::test]
    async fn h264_first_offer_stays_h264() -> anyhow::Result<()> {
        // RFC 8829 keeps the offerer's codec order. A client that wants HEVC
        // must put it first (setCodecPreferences or an HEVC-only offer).
        let (peer, answer) = negotiated_peer(
            &[VideoCodec::H265, VideoCodec::H264],
            &[VideoCodec::H264, VideoCodec::H265],
        )
        .await?;
        assert_eq!(peer.control().video_codec(), VideoCodec::H264);
        assert_eq!(answer_video_codec(&answer), "H264");
        Ok(())
    }
}

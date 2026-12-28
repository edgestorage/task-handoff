//! Single actor owns session authority and applies effects before publishing events.
use crate::{
    channel::{Channel, Clipboard, Control, Decoder, Message},
    contract::*,
    fallback_server::{AttachReply, FallbackEvent},
    framing,
    media::{MediaControl, MediaPeer, PeerEvent},
    session::{Effects, Owner, Phase, Registry},
};
use controlled_instance_core::local_ipc::LocalIpcStream;
use remote_desktop_protocol::fallback::Role;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::{sync::mpsc, task::JoinSet};
use webrtc::data_channel::DataChannel;

const STALE_INPUT_NOTICE_INTERVAL: Duration = Duration::from_secs(2);
const WINDOW_RESIZE_CONFIRM_TIMEOUT: Duration = Duration::from_secs(2);

struct FallbackRuntime {
    viewer: String,
    media: Option<mpsc::Sender<remote_desktop_protocol::fallback::EncodedFrame>>,
    control: Option<mpsc::Sender<String>>,
    codec: Option<crate::codec::VideoCodec>,
    limits: Option<crate::codec::Limits>,
    budget: Option<crate::video::Budget>,
    media_started: bool,
    active: bool,
}

fn input_trace_sample(counter: &AtomicUsize) -> bool {
    let count = counter.fetch_add(1, Ordering::Relaxed);
    count < 20 || count.is_multiple_of(12)
}

fn should_rearm_input_after_geometry(
    input_was_held: bool,
    pending_rearm: bool,
    is_controller: bool,
) -> bool {
    input_was_held || (pending_rearm && is_controller)
}

struct LivePeer {
    id: String,
    owner: Owner,
    input_backend: Option<crate::input_guard::Backend>,
    pointer_mapping: Option<crate::traits::PointerMapping>,
    peer: MediaPeer,
    control: Arc<MediaControl>,
    channels: HashMap<Channel, Arc<dyn DataChannel>>,
    decoder: Decoder,
    reply_seq: u64,
    clipboard_enabled: bool,
    clipboard: String,
    clipboard_baseline_ready: bool,
    native_clipboard: Option<crate::clipboard::Client>,
    ice_expires_at: Option<Instant>,
    pending_ice_expires_at: Option<Instant>,
    ice_restart_pending: bool,
    fallback_generation: Option<String>,
    fallback_active: bool,
    fallback_control: Option<mpsc::Sender<String>>,
    webrtc_connected: bool,
    input_suspension_notice_at: Option<Instant>,
    /// Latest capture suspension payload. A control channel that opens after
    /// the desktop switch (for example UAC during negotiation) still receives
    /// the current state instead of waiting for the next transition.
    capture_suspension: Option<serde_json::Value>,
    /// A geometry transition suspended a live input lease. WGC can emit
    /// `GeometryUnstable` before the replacement geometry exists, so the next
    /// `GeometryChanged` must re-arm even though the registry no longer reports
    /// a held epoch by then.
    geometry_input_rearm_pending: bool,
    window_resize_inflight: bool,
    expected_window_geometry: Option<(crate::traits::Geometry, Instant)>,
}
impl LivePeer {
    /// Seed the remote baseline without emitting it. Enabling clipboard must
    /// not overwrite either side with content that predates the session.
    async fn seed_clipboard_baseline(&mut self) {
        self.clipboard.clear();
        self.clipboard_baseline_ready = false;
        let Some(mut native) = self.native_clipboard.take() else {
            self.clipboard_baseline_ready = true;
            return;
        };
        match native.call(&crate::clipboard::Command::Read).await {
            Ok(crate::clipboard::Reply::Text { text }) => {
                self.clipboard = text;
                self.clipboard_baseline_ready = true;
                self.native_clipboard = Some(native);
            }
            // An empty or non-text clipboard is still a valid baseline.
            Ok(crate::clipboard::Reply::Unavailable) => {
                self.clipboard_baseline_ready = true;
                self.native_clipboard = Some(native);
            }
            Ok(_) => self.native_clipboard = Some(native),
            Err(_) => {
                eprintln!(
                    "REMOTE_DESKTOP_CLIPBOARD_BASELINE_FAILED session={}",
                    self.id
                );
                self.clipboard_enabled = false;
            }
        }
    }

    fn reply_transport(&self, kind: Channel) -> &'static str {
        if self.fallback_control.is_some() {
            "fallback"
        } else if self.channels.contains_key(&kind) {
            "webrtc"
        } else {
            "none"
        }
    }

    async fn clipboard_reply(
        &mut self,
        kind: Channel,
        message: serde_json::Value,
    ) -> anyhow::Result<()> {
        let transport = self.reply_transport(kind);
        let bytes = message["payload"]["text"].as_str().map_or(0, str::len);
        let reply_type = message["type"].as_str().unwrap_or("unknown").to_owned();
        let result = self.reply(kind, message).await;
        eprintln!("REMOTE_DESKTOP_CLIPBOARD_TRACE phase=reply session={} type={reply_type} replySeq={} bytes={bytes} transport={transport} queued={}", self.id, self.reply_seq, transport != "none" && result.is_ok());
        result
    }

    async fn reply(&mut self, kind: Channel, message: serde_json::Value) -> anyhow::Result<()> {
        self.reply_seq += 1;
        let mut envelope = message;
        envelope["v"] = CHANNEL_VERSION.into();
        envelope["seq"] = self.reply_seq.into();
        let text = serde_json::to_string(&envelope)?;
        anyhow::ensure!(
            text.len()
                <= if kind == Channel::Clipboard {
                    crate::channel::MAX_CLIPBOARD_WIRE
                } else {
                    crate::channel::MAX_MESSAGE
                },
            "reply too large"
        );
        if let Some(control) = &self.fallback_control {
            tokio::time::timeout(Duration::from_millis(100), control.send(text)).await??;
            return Ok(());
        }
        let Some(dc) = self.channels.get(&kind) else {
            return Ok(());
        };
        tokio::time::timeout(Duration::from_millis(100), dc.try_send_text(&text)).await??;
        Ok(())
    }
}
struct Service {
    registry: Registry,
    live: HashMap<String, LivePeer>,
    input_guard: Option<crate::input_guard::Client>,
    input_guard_backend: Option<crate::input_guard::Backend>,
    mode: crate::capture::Mode,
    show_cursor: bool,
    source_salt: String,
    window_resize: controlled_instance_protocol::RemoteDesktopWindowResize,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    catalog: Option<crate::platform::window::WindowCatalog>,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    display_catalog: Option<crate::platform::display::DisplayCatalog>,
    pending_source: HashMap<String, crate::capture::Source>,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    selected_source: HashMap<String, (String, crate::platform::display::SourceTarget)>,
    #[cfg(target_os = "linux")]
    surface: Option<crate::surface::Client>,
    events: mpsc::Sender<PeerEvent>,
    fallbacks: HashMap<String, FallbackRuntime>,
}
impl Service {
    fn window_mode_supported(mode: crate::capture::Mode) -> bool {
        #[cfg(target_os = "macos")]
        {
            mode == crate::capture::Mode::Local
        }
        #[cfg(target_os = "linux")]
        {
            matches!(
                mode,
                crate::capture::Mode::Local | crate::capture::Mode::Virtual
            )
        }
        #[cfg(target_os = "windows")]
        {
            mode == crate::capture::Mode::Local
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
        {
            let _ = mode;
            false
        }
    }
    #[cfg(target_os = "linux")]
    async fn ensure_surface(&mut self) -> anyhow::Result<()> {
        if self.surface.is_none() {
            self.surface = Some(crate::surface::Client::spawn(&component_executable()?).await?);
        }
        Ok(())
    }
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    async fn source_catalogs(
        &mut self,
    ) -> anyhow::Result<(
        &mut crate::platform::window::WindowCatalog,
        &mut crate::platform::display::DisplayCatalog,
    )> {
        if self.catalog.is_none() {
            anyhow::ensure!(
                Self::window_mode_supported(self.mode),
                crate::error::BackendError::WindowUnsupported
            );
            #[cfg(target_os = "macos")]
            {
                self.catalog = Some(crate::platform::window::WindowCatalog::with_source_salt(
                    self.source_salt.clone(),
                ));
                self.display_catalog =
                    Some(crate::platform::display::DisplayCatalog::with_source_salt(
                        self.source_salt.clone(),
                    ));
            }
            #[cfg(target_os = "linux")]
            {
                self.ensure_surface().await?;
                let mut config = self.surface.as_ref().unwrap().config();
                config.include_cursor = self.show_cursor;
                self.catalog = Some(crate::platform::window::WindowCatalog::Linux(
                    crate::platform::linux::WindowCatalog::with_source_salt(
                        config.clone(),
                        self.source_salt.clone(),
                    ),
                ));
                self.display_catalog =
                    Some(crate::platform::display::DisplayCatalog::with_source_salt(
                        config,
                        self.source_salt.clone(),
                    ));
            }
            #[cfg(target_os = "windows")]
            {
                self.catalog = Some(crate::platform::window::WindowCatalog::with_source_salt(
                    self.source_salt.clone(),
                ));
                self.display_catalog =
                    Some(crate::platform::display::DisplayCatalog::with_source_salt(
                        self.source_salt.clone(),
                    ));
            }
        } else if self.display_catalog.is_none() {
            anyhow::bail!(crate::error::BackendError::DesktopUnavailable);
        }
        Ok((
            self.catalog.as_mut().unwrap(),
            self.display_catalog.as_mut().unwrap(),
        ))
    }
    async fn resolve_source_target(
        &mut self,
        source_ref: &str,
        owner: &Owner,
    ) -> anyhow::Result<crate::platform::display::SourceTarget> {
        let (windows, displays) = self.source_catalogs().await?;
        match displays.consume(source_ref, owner).await {
            Ok(target) => Ok(crate::platform::display::SourceTarget::Display(target)),
            Err(error)
                if matches!(
                    error.downcast_ref::<crate::catalog::CatalogError>(),
                    Some(crate::catalog::CatalogError::InvalidReference)
                ) =>
            {
                Ok(crate::platform::display::SourceTarget::Window(
                    windows.consume(source_ref, owner).await?,
                ))
            }
            Err(error) => Err(error),
        }
    }
    fn input_environment(&self) -> (Option<String>, Option<std::path::PathBuf>) {
        #[cfg(target_os = "linux")]
        if let Some(surface) = &self.surface {
            return (
                Some(surface.ready.display.clone()),
                surface.ready.authority.clone(),
            );
        }
        (
            std::env::var("DISPLAY").ok(),
            std::env::var_os("XAUTHORITY").map(Into::into),
        )
    }
    async fn effects(&mut self, id: &str, effects: Effects) {
        if effects.close_peer {
            self.pending_source.remove(id);
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            {
                self.selected_source.remove(id);
            }
        }
        let mut close_peer = effects.close_peer;
        if effects.release_input {
            if let Some(guard) = self.input_guard.as_mut() {
                if guard
                    .call(&crate::input_guard::Command::Suspend)
                    .await
                    .is_err()
                {
                    close_peer = true;
                    let _ = self.registry.peer_failed(id, Instant::now());
                }
            }
            if let Some(live) = self.live.get_mut(id) {
                live.control.input.lock().unwrap().release_all();
            }
        }
        if let Some(live) = self.live.get_mut(id) {
            if effects.request_idr {
                live.control.idr.store(true, Ordering::SeqCst);
            }
            if let Ok(snapshot) = self.registry.snapshot(&live.id, &live.owner) {
                live.control.pause(snapshot.media_paused);
            }
        }
        if close_peer {
            if let Some(live) = self.live.remove(id) {
                live.control.input.lock().unwrap().release_all();
                live.peer.close().await;
                let _ = self.registry.drained(id);
            } else {
                // Starting or negotiating sessions may not have a peer yet. Once
                // their reservation is closed there is nothing to drain, so do
                // not leave a Draining record occupying a viewer slot.
                let _ = self.registry.drained(id);
            }
            // A fallback WebSocket can outlive the live peer when the session
            // is stopped or fails before the socket notices the disconnect.
            // Drop every runtime bound to this viewer so neither the fallback
            // sender nor its encoded-frame buffers stay allocated until the
            // control-plane socket timeout.
            self.fallbacks.retain(|_, pair| pair.viewer != id);
            if self.live.is_empty() {
                if let Some(guard) = self.input_guard.take() {
                    let _ = guard.close().await;
                }
                self.input_guard_backend = None;
            }
        }
    }
    async fn fail(&mut self, id: &str) {
        if let Ok(effects) = self.registry.peer_failed(id, Instant::now()) {
            self.effects(id, effects).await;
        }
    }
    async fn fail_backend(&mut self, id: &str, cause: crate::error::BackendError) {
        eprintln!(
            "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.fail_backend session={id} cause={cause}"
        );
        let had_live = self.live.contains_key(id);
        if let Ok(effects) = self.registry.backend_failed(id, cause, Instant::now()) {
            self.effects(id, effects).await;
            // Failed construction owns no live peer/guard. Its resources have
            // already been dropped, so do not hold the slot for a drain timeout.
            if !had_live {
                let _ = self.registry.drained(id);
            }
        }
    }
    fn fallback_channel(bytes: &[u8]) -> Option<Channel> {
        let value: serde_json::Value = serde_json::from_slice(bytes).ok()?;
        let kind = value.get("type")?.as_str()?;
        Some(match kind {
            "control.request" | "input.resume" | "input.suspend" | "input.alive" | "visibility"
            | "stream.keyframe" | "stream.resolution" | "session.stop" | "clipboard.enable"
            | "transport.upgrade" | "window.resize" => Channel::Control,
            "key" | "button" | "wheel" | "text.commit" => Channel::Input,
            "pointer" => Channel::Pointer,
            "clipboard.write" | "clipboard.read" => Channel::Clipboard,
            _ => return None,
        })
    }
    async fn fallback_event(&mut self, event: FallbackEvent) -> anyhow::Result<()> {
        match event {
            FallbackEvent::Attach {
                role,
                generation,
                viewer,
                owner,
                capture_selection,
                media,
                control,
                reply,
            } => {
                let Some(live) = self.live.get_mut(&viewer) else {
                    let _ = reply.send(Err("REMOTE_DESKTOP_NOT_FOUND"));
                    return Ok(());
                };
                if live.owner != owner {
                    let _ = reply.send(Err("REMOTE_DESKTOP_UNAUTHORIZED"));
                    return Ok(());
                }
                if self.registry.snapshot(&viewer, &owner)?.capture_selection != capture_selection {
                    let _ = reply.send(Err("REMOTE_DESKTOP_FALLBACK_TARGET"));
                    return Ok(());
                }
                if live
                    .fallback_generation
                    .as_deref()
                    .is_some_and(|current| current != generation)
                {
                    let _ = reply.send(Err("REMOTE_DESKTOP_FALLBACK_STALE"));
                    return Ok(());
                }
                let pair =
                    self.fallbacks
                        .entry(generation.clone())
                        .or_insert_with(|| FallbackRuntime {
                            viewer: viewer.clone(),
                            media: None,
                            control: None,
                            codec: None,
                            limits: None,
                            budget: None,
                            media_started: false,
                            active: false,
                        });
                if pair.viewer != viewer {
                    let _ = reply.send(Err("REMOTE_DESKTOP_FALLBACK_CONFLICT"));
                    return Ok(());
                }
                match role {
                    Role::Media if pair.media.is_none() => pair.media = media,
                    Role::Control if pair.control.is_none() => pair.control = control,
                    _ => {
                        let _ = reply.send(Err("REMOTE_DESKTOP_FALLBACK_DUPLICATE"));
                        return Ok(());
                    }
                }
                let profile = self
                    .fallbacks
                    .get(&generation)
                    .and_then(|pair| Some((pair.codec?, pair.limits?, pair.budget?)));
                let (codec, limits, budget) = match profile {
                    Some(profile) => profile,
                    None => {
                        let Some(live) = self.live.get(&viewer) else {
                            let _ = reply.send(Err("REMOTE_DESKTOP_NOT_FOUND"));
                            return Ok(());
                        };
                        let geometry = self
                            .registry
                            .snapshot(&viewer, &owner)?
                            .capture_geometry
                            .unwrap_or(crate::session::CaptureGeometry {
                                width: 1280,
                                height: 720,
                            });
                        let codec = live.control.video_codec();
                        // No explicit limit means the fallback default, not the
                        // WebRTC 60 fps ceiling. This keeps old viewers on level
                        // 4.0 while an explicit 60 fps request opts into 4.2.
                        let frame_rate = live
                            .control
                            .frame_rate_limit()
                            .map_or(crate::video::FALLBACK_DEFAULT_FRAME_RATE, |frame_rate| {
                                frame_rate.clamp(1, crate::video::FALLBACK_MAX_FRAME_RATE)
                            });
                        let resolution = live.control.resolution_limit().map_or(
                            (
                                crate::video::FALLBACK_MAX_WIDTH,
                                crate::video::FALLBACK_MAX_HEIGHT,
                            ),
                            |(width, height)| {
                                (
                                    width.min(crate::video::FALLBACK_MAX_WIDTH),
                                    height.min(crate::video::FALLBACK_MAX_HEIGHT),
                                )
                            },
                        );
                        let level_width = resolution.0.min(geometry.width);
                        let level_height = resolution.1.min(geometry.height);
                        let limits = crate::video::fallback_limits(
                            codec,
                            level_width,
                            level_height,
                            frame_rate,
                        );
                        let budget = crate::video::Budget::select_with_limits_resolution_and_fps(
                            geometry.width,
                            geometry.height,
                            crate::video::INITIAL_BITRATE,
                            limits,
                            Some(resolution),
                            Some(frame_rate),
                        );
                        (codec, limits, budget)
                    }
                };
                if let Some(pair) = self.fallbacks.get_mut(&generation) {
                    pair.codec.get_or_insert(codec);
                    pair.limits.get_or_insert(limits);
                    pair.budget.get_or_insert(budget);
                }
                let _ = reply.send(Ok(AttachReply {
                    width: budget.width,
                    height: budget.height,
                    fps: budget.fps,
                    bitrate: crate::video::INITIAL_BITRATE,
                    codec: codec.fallback_codec_string(limits.level),
                }));
                self.activate_fallback(&generation).await?;
            }
            FallbackEvent::MediaStarted { generation } => {
                if let Some(pair) = self.fallbacks.get_mut(&generation) {
                    pair.media_started = true;
                }
                self.send_fallback_ready(&generation).await?;
            }
            FallbackEvent::Keyframe { generation } => {
                if let Some(pair) = self.fallbacks.get(&generation) {
                    if let Some(live) = self.live.get_mut(&pair.viewer) {
                        live.control.idr.store(true, Ordering::SeqCst);
                    }
                }
            }
            FallbackEvent::ControlMessage {
                generation,
                bytes,
                received,
            } => {
                let Some(pair) = self.fallbacks.get(&generation).filter(|pair| pair.active) else {
                    return Ok(());
                };
                let viewer = pair.viewer.clone();
                let Some(kind) = Self::fallback_channel(&bytes) else {
                    return Ok(());
                };
                if received.elapsed() > Duration::from_millis(100) && kind != Channel::Pointer {
                    let effects = self
                        .registry
                        .suspend_input(&viewer, "fallback-queue-delay")?;
                    self.effects(&viewer, effects).await;
                    return Ok(());
                }
                let Some(Ok((message, _warning))) = self
                    .live
                    .get_mut(&viewer)
                    .map(|live| live.decoder.decode(kind, &bytes))
                else {
                    return Ok(());
                };
                self.message(viewer, message, None).await?;
            }
            FallbackEvent::Detach { role, generation } => {
                self.detach_fallback(role, &generation).await?;
            }
        }
        Ok(())
    }
    async fn activate_fallback(&mut self, generation: &str) -> anyhow::Result<()> {
        let Some((codec, limits, budget)) = self
            .fallbacks
            .get(generation)
            .and_then(|pair| Some((pair.codec?, pair.limits?, pair.budget?)))
        else {
            return Ok(());
        };
        let Some(pair) = self.fallbacks.get_mut(generation) else {
            return Ok(());
        };
        if pair.active || pair.media.is_none() || pair.control.is_none() {
            return Ok(());
        }
        let viewer = pair.viewer.clone();
        let media = pair.media.clone().unwrap();
        let control = pair.control.clone().unwrap();
        pair.active = true;
        // Only one fallback generation can be live for a viewer. If a stale
        // pair missed its Detach event during a reconnect, drop it now rather
        // than retaining its senders and frame buffers for the session.
        self.fallbacks
            .retain(|candidate, runtime| candidate == generation || runtime.viewer != viewer);
        let events = self.events.clone();
        let owner = {
            let Some(live) = self.live.get_mut(&viewer) else {
                return Ok(());
            };
            live.fallback_generation = Some(generation.into());
            live.fallback_active = true;
            live.fallback_control = Some(control);
            live.control.set_fallback_format(codec, limits);
            live.control
                .set_stream_limits(Some((budget.width, budget.height)), Some(budget.fps));
            live.control.set_fallback(Some(media));
            live.control.pause(false);
            live.control.idr.store(true, Ordering::SeqCst);
            // WebRTC may never have reached Connected. The fallback path owns
            // the same capture/encode loop and must start it explicitly.
            live.peer.start(viewer.clone(), events).await?;
            live.owner.clone()
        };
        self.registry.fallback_activated(&viewer)?;
        self.replay_capture_suspension(&viewer).await?;
        // Keep the peer connection and data channels alive. WebRTC keeps
        // negotiating and sending the same encoded frames in the background;
        // the browser promotes it after decoding a real video frame.
        if let Ok(snapshot) = self.registry.snapshot(&viewer, &owner) {
            if snapshot.input_epoch.is_some() {
                let effects = self.registry.suspend_input(&viewer, "fallback-active")?;
                self.effects(&viewer, effects).await;
            }
        }
        self.send_fallback_ready(generation).await
    }
    async fn upgrade_transport(&mut self, id: &str) -> anyhow::Result<()> {
        let (active, connected, generation, control) = {
            let Some(live) = self.live.get(id) else {
                return Ok(());
            };
            (
                live.fallback_active,
                live.webrtc_connected,
                live.fallback_generation.clone(),
                live.fallback_control.clone(),
            )
        };
        if !active {
            return Ok(());
        }
        if !connected {
            if let Some(control) = control {
                let text = serde_json::to_string(&serde_json::json!({
                    "type":"error",
                    "payload":{"code":"REMOTE_DESKTOP_WEBRTC_NOT_READY"}
                }))?;
                let _ = tokio::time::timeout(Duration::from_millis(100), control.send(text)).await;
            }
            return Ok(());
        }
        let effects = self.registry.webrtc_upgraded(id)?;
        self.effects(id, effects).await;
        if let Some(control) = control {
            let text = serde_json::to_string(&serde_json::json!({
                "type":"transport.upgraded",
                "payload":{"transport":"webrtc"}
            }))?;
            let _ = tokio::time::timeout(Duration::from_millis(100), control.send(text)).await;
        }
        if let Some(live) = self.live.get_mut(id) {
            live.fallback_active = false;
            live.fallback_generation = None;
            live.fallback_control = None;
            live.control.set_fallback(None);
            live.control.set_webrtc_ready(true);
            // The browser re-applies its explicit resolution preset after the
            // upgrade. Clearing the fallback cap restores auto/full quality.
            live.control.set_stream_limits(None, None);
            live.control.pause(false);
            live.control.idr.store(true, Ordering::SeqCst);
            live.control
                .pacing
                .request_idr
                .store(true, Ordering::SeqCst);
        }
        if let Some(generation) = generation {
            // Dropping both senders ends the fallback WebSockets and releases
            // the control-plane capacity slot without touching the session.
            self.fallbacks.remove(&generation);
        }
        self.replay_capture_suspension(id).await?;
        Ok(())
    }
    async fn send_fallback_ready(&mut self, generation: &str) -> anyhow::Result<()> {
        let Some(pair) = self.fallbacks.get(generation) else {
            return Ok(());
        };
        if !pair.active || !pair.media_started {
            return Ok(());
        }
        let Some(control) = pair.control.clone() else {
            return Ok(());
        };
        let text = serde_json::to_string(&serde_json::json!({
            "type":"fallback.ready",
            "payload":{"fallbackGeneration":generation}
        }))?;
        let _ = tokio::time::timeout(Duration::from_millis(100), control.send(text)).await;
        Ok(())
    }
    async fn detach_fallback(&mut self, _role: Role, generation: &str) -> anyhow::Result<()> {
        let Some(pair) = self.fallbacks.remove(generation) else {
            return Ok(());
        };
        let viewer = pair.viewer;
        if let Some(live) = self.live.get_mut(&viewer) {
            if live.fallback_generation.as_deref() == Some(generation) {
                live.fallback_generation = None;
                live.fallback_control = None;
                live.control.set_fallback(None);
                // Keep the session sticky but pause the shared encoder during the
                // bounded reconnect window; never fall through to the closed
                // WebRTC track.
                live.control.pause(true);
                if let Ok(snapshot) = self.registry.snapshot(&viewer, &live.owner.clone()) {
                    if snapshot.input_epoch.is_some() {
                        let effects = self
                            .registry
                            .suspend_input(&viewer, "fallback-disconnected")?;
                        self.effects(&viewer, effects).await;
                    }
                }
            }
        }
        Ok(())
    }
    async fn command(&mut self, request: &Request) -> Reply {
        if request.boot_id != self.registry.boot_id() {
            return Reply::Error {
                code: "REMOTE_DESKTOP_STALE_BOOT".into(),
            };
        }
        if request.request_id.is_empty() || request.request_id.len() > 128 {
            return Reply::Error {
                code: "REMOTE_DESKTOP_INVALID_REQUEST".into(),
            };
        }
        let result = self.execute(request).await;
        result.unwrap_or_else(|_| Reply::Error {
            code: "REMOTE_DESKTOP_OPERATION_FAILED".into(),
        })
    }
    async fn execute(&mut self, r: &Request) -> anyhow::Result<Reply> {
        let now = Instant::now();
        // Registry errors are stable, redacted codes. Transport/library details
        // never become a response body (they can contain SDP/candidates).
        macro_rules! authority {
            ($expr:expr) => {
                match $expr {
                    Ok(v) => v,
                    Err(e) => {
                        return Ok(Reply::Error {
                            code: e.to_string(),
                        })
                    }
                }
            };
        }
        Ok(match &r.command {
            Command::ListSources { owner } => {
                // Enumeration is an on-demand catalog read, not a viewer
                // reservation. Active viewers may need it to switch scope.
                #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
                {
                    let (windows, displays) = match self.source_catalogs().await {
                        Ok(catalogs) => catalogs,
                        Err(error) => {
                            return Ok(Reply::Error {
                                code: crate::error::BackendError::from_error(&error).to_string(),
                            });
                        }
                    };
                    let mut sources = match displays.enumerate(owner.clone()).await {
                        Ok(sources) => sources,
                        Err(error) => {
                            return Ok(Reply::Error {
                                code: crate::error::BackendError::from_error(&error).to_string(),
                            })
                        }
                    };
                    match windows.enumerate(owner.clone()).await {
                        Ok(mut windows) => sources.append(&mut windows),
                        Err(_) if sources.is_empty() => {
                            return Ok(Reply::Error {
                                code: crate::error::BackendError::WindowUnsupported.to_string(),
                            })
                        }
                        Err(_) => {}
                    }
                    return Ok(Reply::Sources { sources });
                }
                #[allow(unreachable_code)]
                let _ = owner;
                Reply::Error {
                    code: crate::error::BackendError::PlatformUnsupported.to_string(),
                }
            }
            Command::Probe => Reply::Capability {
                capability: Box::new(crate::preflight::probe(self.mode, self.show_cursor)),
            },
            Command::Metrics {
                owner,
                viewer_session_id,
            } => {
                authority!(self.registry.snapshot(viewer_session_id, owner));
                match self.live.get(viewer_session_id) {
                    Some(live) => Reply::Metrics {
                        metrics: live.peer.metrics(),
                    },
                    None => Reply::Error {
                        code: "REMOTE_DESKTOP_INVALID_STATE".into(),
                    },
                }
            }
            Command::Reserve {
                owner,
                capture_selection,
            }
            | Command::Takeover {
                owner,
                capture_selection,
                ..
            } => {
                let takeover = match &r.command {
                    Command::Takeover {
                        viewer_session_id, ..
                    } => Some(viewer_session_id.as_str()),
                    _ => None,
                };
                #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
                let prepared = if self.mode == crate::capture::Mode::Control {
                    None
                } else if self.mode == crate::capture::Mode::Synthetic {
                    Some((None, crate::capture::Source::Synthetic))
                } else {
                    let retained = takeover.and_then(|viewer_session_id| {
                        self.selected_source
                            .get(viewer_session_id)
                            .filter(|(reference, _)| reference == &capture_selection.source_ref)
                            .map(|(_, target)| target.clone())
                    });
                    let target = match retained {
                        Some(target) => target,
                        None => match self
                            .resolve_source_target(&capture_selection.source_ref, owner)
                            .await
                        {
                            Ok(target) => target,
                            Err(error) => {
                                return Ok(Reply::Error {
                                    code: crate::error::BackendError::from_error(&error)
                                        .to_string(),
                                });
                            }
                        },
                    };
                    match target.source(self.show_cursor) {
                        Ok(mut source) => {
                            if let Err(error) = source.refresh_geometry() {
                                return Ok(Reply::Error {
                                    code: crate::error::BackendError::from_error(&error)
                                        .to_string(),
                                });
                            }
                            Some((Some(target), source))
                        }
                        Err(error) => {
                            return Ok(Reply::Error {
                                code: crate::error::BackendError::from_error(&error).to_string(),
                            });
                        }
                    }
                };
                let replacement = if let Command::Takeover {
                    viewer_session_id, ..
                } = &r.command
                {
                    let effects = authority!(self.registry.prepare_takeover(
                        &r.request_id,
                        viewer_session_id,
                        owner,
                        capture_selection,
                        now
                    ));
                    self.effects(viewer_session_id, effects).await;
                    let _ = self.registry.drained(viewer_session_id);
                    Some(viewer_session_id.as_str())
                } else {
                    None
                };
                let (snapshot, attach_token) = authority!(self.registry.reserve_for(
                    &r.request_id,
                    owner.clone(),
                    capture_selection.clone(),
                    replacement,
                    now
                ));
                #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
                if let Some((target, source)) = prepared {
                    if let Some(target) = target {
                        self.selected_source.insert(
                            snapshot.viewer_session_id.clone(),
                            (capture_selection.source_ref.clone(), target),
                        );
                    }
                    self.pending_source
                        .insert(snapshot.viewer_session_id.clone(), source);
                }
                Reply::Reserved {
                    attach_expires_at: self
                        .registry
                        .attach_expires_at(&snapshot.viewer_session_id, Instant::now())?,
                    snapshot,
                    attach_token,
                }
            }
            Command::Attach {
                owner,
                viewer_session_id,
                capture_selection,
                attach_token,
                ..
            } => {
                let snapshot = authority!(self.registry.attach(
                    viewer_session_id,
                    owner,
                    capture_selection,
                    attach_token,
                    now
                ));
                if self.mode != crate::capture::Mode::Control {
                    let source_result =
                        self.pending_source
                            .remove(viewer_session_id)
                            .ok_or_else(|| {
                                anyhow::anyhow!(crate::error::BackendError::DesktopUnavailable)
                            });
                    let mut source = match source_result {
                        Ok(s) => s,
                        Err(error) => {
                            let cause = crate::error::BackendError::from_error(&error);
                            self.fail_backend(viewer_session_id, cause).await;
                            return Ok(Reply::Error {
                                code: cause.to_string(),
                            });
                        }
                    };
                    let geometry = match source.refresh_geometry() {
                        Ok(g) => g,
                        Err(e) => {
                            let cause = crate::error::BackendError::from_error(&e);
                            self.fail_backend(viewer_session_id, cause).await;
                            return Ok(Reply::Error {
                                code: cause.to_string(),
                            });
                        }
                    };
                    self.registry
                        .capture_geometry(viewer_session_id, geometry)?;
                    let (display, authority) = self.input_environment();
                    let backend = if self.mode == crate::capture::Mode::Synthetic {
                        crate::input_guard::Backend::Synthetic
                    } else {
                        crate::input_guard::Backend::Native {
                            geometry,
                            display: display.clone(),
                            authority: authority.clone(),
                        }
                    };
                    #[cfg(target_os = "macos")]
                    let backend = match &source {
                        crate::capture::Source::Native(c) => {
                            c.window_input()
                                .map(|(identity, geometry)| {
                                    crate::input_guard::Backend::MacWindow { identity, geometry }
                                })
                                .unwrap_or(backend)
                        }
                        _ => backend,
                    };
                    #[cfg(target_os = "linux")]
                    let backend = match &source {
                        crate::capture::Source::X11(c) => c
                            .window_input()
                            .map(
                                |(window, geometry)| crate::input_guard::Backend::LinuxWindow {
                                    window,
                                    geometry,
                                    display: display.clone(),
                                    authority: authority.clone(),
                                },
                            )
                            .unwrap_or(backend),
                        _ => backend,
                    };
                    #[cfg(target_os = "windows")]
                    let backend = match &source {
                        crate::capture::Source::Native(c) => c
                            .window_input()
                            .map(|(identity, geometry)| {
                                crate::input_guard::Backend::WindowsWindow { identity, geometry }
                            })
                            .unwrap_or(backend),
                        _ => backend,
                    };
                    let peer = match MediaPeer::with_source(
                        viewer_session_id.clone(),
                        self.events.clone(),
                        source,
                    )
                    .await
                    {
                        Ok(p) => p,
                        Err(error) => {
                            eprintln!(
                                "REMOTE_DESKTOP_ATTACH_TRACE phase=peer.failed session={viewer_session_id} cause={error:#}"
                            );
                            self.fail(viewer_session_id).await;
                            return Ok(Reply::Error {
                                code: "REMOTE_DESKTOP_PEER_FAILED".into(),
                            });
                        }
                    };
                    let input_backend = Some(backend.clone());
                    if self.input_guard.is_none() {
                        match crate::input_guard::Client::spawn(&component_executable()?, backend)
                            .await
                        {
                            Ok(guard) => {
                                self.input_guard = Some(guard);
                                self.input_guard_backend = input_backend.clone();
                            }
                            Err(error) => {
                                peer.close().await;
                                let cause = error
                                    .downcast_ref::<crate::error::BackendError>()
                                    .copied()
                                    .unwrap_or(crate::error::BackendError::InputGuardFailed);
                                self.fail_backend(viewer_session_id, cause).await;
                                return Ok(Reply::Error {
                                    code: cause.to_string(),
                                });
                            }
                        }
                    }
                    let control = peer.control();
                    self.live.insert(
                        viewer_session_id.clone(),
                        LivePeer {
                            id: viewer_session_id.clone(),
                            owner: owner.clone(),
                            input_backend,
                            pointer_mapping: None,
                            peer,
                            control,
                            channels: HashMap::new(),
                            decoder: Decoder::default(),
                            reply_seq: 0,
                            clipboard_enabled: false,
                            clipboard: String::new(),
                            clipboard_baseline_ready: false,
                            native_clipboard: None,
                            ice_expires_at: None,
                            pending_ice_expires_at: None,
                            ice_restart_pending: false,
                            fallback_generation: None,
                            fallback_active: false,
                            fallback_control: None,
                            webrtc_connected: false,
                            input_suspension_notice_at: None,

                            capture_suspension: None,
                            geometry_input_rearm_pending: false,
                            window_resize_inflight: false,
                            expected_window_geometry: None,
                        },
                    );
                }
                Reply::Snapshot {
                    snapshot: self
                        .registry
                        .snapshot(viewer_session_id, owner)
                        .unwrap_or(snapshot),
                }
            }
            Command::Snapshot {
                owner,
                viewer_session_id,
            } => Reply::Snapshot {
                snapshot: authority!(self.registry.snapshot(viewer_session_id, owner)),
            },
            Command::Stop {
                owner,
                viewer_session_id,
            } => {
                self.pending_source.remove(viewer_session_id);
                let effects = authority!(self.registry.stop(viewer_session_id, owner, now));
                self.effects(viewer_session_id, effects).await;
                let _ = self.registry.drained(viewer_session_id);
                Reply::Stopped
            }
            Command::ForceStop { viewer_session_id } => {
                let effects = authority!(self.registry.force_stop(viewer_session_id, now));
                self.effects(viewer_session_id, effects).await;
                self.pending_source.remove(viewer_session_id);
                let _ = self.registry.drained(viewer_session_id);
                Reply::Stopped
            }
            Command::SignalAlive {
                owner,
                viewer_session_id,
            } => {
                authority!(self.registry.snapshot(viewer_session_id, owner));
                authority!(self.registry.signal_alive(viewer_session_id, now));
                Reply::Acknowledged
            }
            Command::SignalClosed {
                owner,
                viewer_session_id,
            } => {
                authority!(self.registry.snapshot(viewer_session_id, owner));
                let effects = authority!(self.registry.signal_closed(viewer_session_id, now));
                self.effects(viewer_session_id, effects).await;
                Reply::Stopped
            }
            Command::ConfigureIce {
                owner,
                viewer_session_id,
                ice_servers,
                ice_credentials_expires_at,
            } => {
                authority!(self.registry.snapshot(viewer_session_id, owner));
                let wall = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)?
                    .as_millis() as u64;
                if ice_servers.len() > 16
                    || ice_credentials_expires_at.is_some_and(|at| at <= wall)
                    || ice_servers.iter().any(|s| {
                        s.urls.is_empty()
                            || s.urls.len() > 16
                            || s.urls.iter().any(|u| u.len() > 2048)
                            || s.username.len() > 1024
                            || s.credential.len() > 1024
                    })
                {
                    return Ok(Reply::Error {
                        code: "REMOTE_DESKTOP_ICE_CONFIG_INVALID".into(),
                    });
                }
                let Some(live) = self.live.get_mut(viewer_session_id) else {
                    return Ok(Reply::Error {
                        code: "REMOTE_DESKTOP_INVALID_STATE".into(),
                    });
                };
                let configured = live.peer.configure_ice(ice_servers).await;
                let preserve_fallback = live.fallback_active;
                if configured.is_err() {
                    if !preserve_fallback {
                        self.fail(viewer_session_id).await;
                    }
                    return Ok(Reply::Error {
                        code: "REMOTE_DESKTOP_ICE_CONFIG_INVALID".into(),
                    });
                }
                let next_expiry = ice_credentials_expires_at
                    .map(|at| Instant::now() + Duration::from_millis(at - wall));
                // A configuration ACK does not prove a renewed allocation. Keep
                // the OLD expiry until the restarted generation reaches a
                // connected pair and publishes transportGeneration.
                if live.ice_expires_at.is_none() {
                    live.ice_expires_at = next_expiry;
                } else {
                    live.pending_ice_expires_at = next_expiry;
                    live.ice_restart_pending = false;
                }
                Reply::Acknowledged
            }
            Command::Candidate {
                owner,
                viewer_session_id,
                candidate,
            } => {
                authority!(self.registry.snapshot(viewer_session_id, owner));
                if candidate.candidate.len() > 4096
                    || candidate.sdp_mid.as_ref().is_some_and(|v| v.len() > 256)
                    || candidate.sdp_m_line_index.is_some_and(|v| v > 1)
                {
                    return Ok(Reply::Error {
                        code: "REMOTE_DESKTOP_CANDIDATE_INVALID".into(),
                    });
                }
                let Some(live) = self.live.get(viewer_session_id) else {
                    return Ok(Reply::Error {
                        code: "REMOTE_DESKTOP_INVALID_STATE".into(),
                    });
                };
                match live.peer.candidate(candidate).await {
                    Ok(()) => Reply::Acknowledged,
                    Err(_) => Reply::Error {
                        code: "REMOTE_DESKTOP_CANDIDATE_INVALID".into(),
                    },
                }
            }
            Command::Offer {
                owner,
                viewer_session_id,
                sdp,
            } => {
                let snapshot = authority!(self.registry.snapshot(viewer_session_id, owner));
                if !matches!(snapshot.phase, Phase::Negotiating | Phase::Active) {
                    return Ok(Reply::Error {
                        code: "REMOTE_DESKTOP_INVALID_STATE".into(),
                    });
                }
                let fallback_active = self
                    .live
                    .get(viewer_session_id)
                    .is_some_and(|live| live.fallback_active);
                if snapshot.phase == Phase::Active && !fallback_active {
                    let effects = authority!(self
                        .registry
                        .suspend_input(viewer_session_id, "renegotiation"));
                    self.effects(viewer_session_id, effects).await;
                }
                let Some(live) = self.live.get_mut(viewer_session_id) else {
                    return Ok(Reply::Error {
                        code: "REMOTE_DESKTOP_BACKEND_NOT_IMPLEMENTED".into(),
                    });
                };
                match live.peer.answer(sdp.clone(), fallback_active).await {
                    Ok((sdp, restarted)) => {
                        if restarted && live.pending_ice_expires_at.is_some() {
                            live.ice_restart_pending = true;
                        }
                        Reply::Answer { sdp }
                    }
                    Err(_) => {
                        // Negotiation failure is recoverable: the browser can
                        // select the WebSocket fallback on the same viewer
                        // session. Keep the component-owned session alive so
                        // the fallback endpoint remains authoritative.
                        eprintln!("remote-desktop negotiation failed");
                        Reply::Error {
                            code: "REMOTE_DESKTOP_NEGOTIATION_FAILED".into(),
                        }
                    }
                }
            }
            Command::Shutdown => {
                for (_, live) in self.live.drain() {
                    live.control.input.lock().unwrap().release_all();
                    live.peer.close().await;
                }
                if let Some(guard) = self.input_guard.take() {
                    let _ = guard.close().await;
                }
                self.input_guard_backend = None;
                Reply::Stopped
            }
        })
    }
    async fn event(&mut self, event: PeerEvent) -> anyhow::Result<()> {
        let id = match &event {
            PeerEvent::Connected(id)
            | PeerEvent::Disconnected(id)
            | PeerEvent::Failed(id)
            | PeerEvent::Recovering(id)
            | PeerEvent::Recovered(id) => id,
            PeerEvent::Channel { session, .. }
            | PeerEvent::Message { session, .. }
            | PeerEvent::BackendFailed { session, .. }
            | PeerEvent::CaptureSuspended { session, .. }
            | PeerEvent::CaptureResumed { session }
            | PeerEvent::PointerMapping { session, .. }
            | PeerEvent::GeometryChanged { session, .. }
            | PeerEvent::GeometryUnstable { session, .. } => session,
        };
        let Some(owner) = self.live.get(id).map(|live| live.owner.clone()) else {
            return Ok(());
        };
        if let Some(live) = self.live.get_mut(id).filter(|live| live.fallback_active) {
            match &event {
                PeerEvent::Channel { kind, channel, .. } => {
                    live.channels.insert(*kind, channel.clone());
                    if *kind == Channel::Control {
                        if let Some(payload) = live.capture_suspension.clone() {
                            live.reply(Channel::Control, capture_suspended_message(payload))
                                .await?;
                        }
                    }
                    return Ok(());
                }
                // Fallback control owns input while it is active. WebRTC data
                // channel messages remain ignored until the explicit upgrade.
                PeerEvent::Message { .. } => return Ok(()),
                PeerEvent::Connected(session) | PeerEvent::Recovered(session) => {
                    live.webrtc_connected = true;
                    live.control.set_webrtc_ready(true);
                    live.control.idr.store(true, Ordering::SeqCst);
                    live.control
                        .pacing
                        .request_idr
                        .store(true, Ordering::SeqCst);
                    live.peer
                        .start(session.clone(), self.events.clone())
                        .await?;
                    return Ok(());
                }
                PeerEvent::Recovering(_) | PeerEvent::Disconnected(_) | PeerEvent::Failed(_) => {
                    live.webrtc_connected = false;
                    live.control.set_webrtc_ready(false);
                    return Ok(());
                }
                _ => {}
            }
        }
        match event {
            PeerEvent::Connected(id) => {
                let phase = self.registry.snapshot(&id, &owner)?.phase;
                if phase == Phase::Negotiating {
                    self.registry.connected(&id, Instant::now())?;
                } else {
                    self.recover_transport(&id, Instant::now())?;
                }
                let live = self
                    .live
                    .get_mut(&id)
                    .ok_or_else(|| anyhow::anyhow!("peer closed"))?;
                live.webrtc_connected = true;
                live.control.set_webrtc_ready(true);
                live.control.idr.store(true, Ordering::SeqCst);
                live.peer.start(id, self.events.clone()).await?;
                let snapshot = self.registry.snapshot(&live.id, &live.owner)?;
                live.control.pause(snapshot.media_paused);
            }
            PeerEvent::Recovering(id) => {
                if let Some(live) = self.live.get_mut(&id) {
                    live.webrtc_connected = false;
                    live.control.set_webrtc_ready(false);
                }
                if self.registry.snapshot(&id, &owner)?.phase == Phase::Active {
                    let effects = self.registry.ice_disconnected(&id, Instant::now())?;
                    self.effects(&id, effects).await;
                }
            }
            PeerEvent::Recovered(id) => {
                if let Some(live) = self.live.get_mut(&id) {
                    live.webrtc_connected = true;
                    live.control.set_webrtc_ready(true);
                }
                if self.registry.snapshot(&id, &owner)?.phase == Phase::Active {
                    self.recover_transport(&id, Instant::now())?;
                }
            }
            PeerEvent::Disconnected(id) => {
                if let Some(live) = self.live.get_mut(&id) {
                    live.webrtc_connected = false;
                    live.control.set_webrtc_ready(false);
                }
                let effects = self.registry.ice_disconnected(&id, Instant::now())?;
                self.effects(&id, effects).await;
            }
            PeerEvent::Failed(id) => {
                if let Some(live) = self.live.get_mut(&id) {
                    live.webrtc_connected = false;
                    live.control.set_webrtc_ready(false);
                }
                self.fail(&id).await
            }
            PeerEvent::GeometryUnstable {
                session,
                acknowledged,
            } => {
                let input_was_held = self.suspend_input_for_geometry(&session, &owner).await?;
                if input_was_held {
                    if let Some(live) = self.live.get_mut(&session) {
                        live.geometry_input_rearm_pending = true;
                    }
                    self.notify_geometry_input_suspended(&session, &owner)
                        .await?;
                }
                eprintln!(
                    "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.unstable session={session} inputWasHeld={input_was_held}"
                );
                let _ = acknowledged.send(());
            }
            PeerEvent::GeometryChanged {
                session,
                geometry,
                acknowledged,
            } => {
                let capture_matches = self
                    .registry
                    .snapshot(&session, &owner)?
                    .capture_geometry
                    .is_some_and(|capture| {
                        capture.width == geometry.width && capture.height == geometry.height
                    });
                let expected = self.live.get_mut(&session).is_some_and(|live| {
                    let now = Instant::now();
                    match classify_expected_window_geometry(
                        live.expected_window_geometry,
                        geometry,
                        capture_matches,
                        now,
                    ) {
                        ExpectedWindowGeometry::Matched => {
                            live.expected_window_geometry = None;
                            true
                        }
                        ExpectedWindowGeometry::Expired => {
                            live.expected_window_geometry = None;
                            false
                        }
                        ExpectedWindowGeometry::Unrelated => false,
                    }
                });
                if expected {
                    eprintln!(
                        "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.window_resize.expected_geometry session={session} geometry={geometry:?}"
                    );
                    let _ = acknowledged.send(true);
                    return Ok(());
                }
                let started = Instant::now();
                eprintln!(
                    "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.received session={session} geometry={geometry:?}"
                );
                let input_was_held = self.suspend_input_for_geometry(&session, &owner).await?;
                let pending_rearm = self
                    .live
                    .get(&session)
                    .is_some_and(|live| live.geometry_input_rearm_pending);
                let is_controller = self.registry.snapshot(&session, &owner)?.is_controller;
                eprintln!(
                    "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.input_suspended session={session} inputWasHeld={input_was_held} pendingRearm={pending_rearm} controller={is_controller} elapsedMs={}",
                    started.elapsed().as_millis()
                );
                let live_backend = self
                    .live
                    .get(&session)
                    .and_then(|live| live.input_backend.clone());
                let guard_matches = live_backend.as_ref().is_some_and(|backend| {
                    self.input_guard_backend
                        .as_ref()
                        .is_some_and(|guard| guard.same_binding(backend))
                });
                eprintln!(
                    "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.guard_match session={session} matches={guard_matches} elapsedMs={}",
                    started.elapsed().as_millis()
                );
                if guard_matches {
                    let guard = self
                        .input_guard
                        .as_mut()
                        .ok_or_else(|| anyhow::anyhow!("input guard closed"))?;
                    let guard_started = Instant::now();
                    let reply = guard
                        .call(&crate::input_guard::Command::Geometry { geometry })
                        .await;
                    let reply = match reply {
                        Ok(reply) => {
                            eprintln!(
                                "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.guard_call.end session={session} elapsedMs={}",
                                guard_started.elapsed().as_millis()
                            );
                            reply
                        }
                        Err(error) => {
                            eprintln!(
                                "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.guard_call.error session={session} elapsedMs={} error={error}",
                                guard_started.elapsed().as_millis()
                            );
                            return Err(error);
                        }
                    };
                    if matches!(
                        reply,
                        crate::input_guard::Event::Suspended {
                            cause: crate::error::BackendError::GeometryChanged
                        }
                    ) {
                        eprintln!(
                            "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.ack session={session} acknowledged=false reason=guard_geometry_changed elapsedMs={}",
                            started.elapsed().as_millis()
                        );
                        if input_was_held {
                            self.notify_geometry_input_suspended(&session, &owner)
                                .await?;
                        }
                        let _ = acknowledged.send(false);
                        return Ok(());
                    }
                    anyhow::ensure!(
                        matches!(reply, crate::input_guard::Event::Released),
                        "REMOTE_DESKTOP_INPUT_GUARD_FAILED"
                    );
                    self.input_guard_backend
                        .as_mut()
                        .ok_or_else(|| anyhow::anyhow!("input guard closed"))?
                        .set_geometry(geometry);
                }
                self.registry.capture_geometry(&session, geometry)?;
                if let Some(backend) = self
                    .live
                    .get_mut(&session)
                    .and_then(|live| live.input_backend.as_mut())
                {
                    backend.set_geometry(geometry);
                }
                // A held lease is a native geometry transition, not a control
                // handoff. The guard already validated the replacement
                // geometry, so re-arm locally instead of forcing the
                // controller to race `input.resume` against further changes.
                // Maximizing or dragging a window emits several updates in a
                // row; each one would otherwise round-trip through the client
                // with a new revision and can leave input paused when the
                // retries fall behind.
                let should_rearm =
                    should_rearm_input_after_geometry(input_was_held, pending_rearm, is_controller);
                if pending_rearm && !is_controller {
                    if let Some(live) = self.live.get_mut(&session) {
                        live.geometry_input_rearm_pending = false;
                    }
                }
                let rearmed = should_rearm && self.rearm_input_after_geometry(&session).await?;
                if should_rearm {
                    if let Some(live) = self.live.get_mut(&session) {
                        live.geometry_input_rearm_pending = false;
                    }
                }
                if !rearmed && (input_was_held || is_controller) {
                    self.notify_geometry_input_suspended(&session, &owner)
                        .await?;
                }
                // Snapshot enters the actor's ordered output before another input
                // can arm. Old revision/epoch is invalid even for move-only changes.
                eprintln!(
                    "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.ack session={session} acknowledged=true elapsedMs={}",
                    started.elapsed().as_millis()
                );
                let _ = acknowledged.send(true);
            }
            PeerEvent::BackendFailed { session, cause } => {
                self.fail_backend(&session, cause).await;
            }
            PeerEvent::CaptureSuspended { session, cause } => {
                if let Some(live) = self.live.get_mut(&session) {
                    let payload = capture_suspended_notice(cause);
                    live.capture_suspension = Some(payload.clone());
                    live.reply(Channel::Control, capture_suspended_message(payload))
                        .await?;
                }
            }
            PeerEvent::CaptureResumed { session } => {
                if let Some(live) = self.live.get_mut(&session) {
                    if live.capture_suspension.take().is_some() {
                        live.reply(
                            Channel::Control,
                            serde_json::json!({"type":"stream.resumed","payload":{}}),
                        )
                        .await?;
                    }
                }
            }
            PeerEvent::PointerMapping { session, mapping } => {
                let Some(live) = self.live.get_mut(&session) else {
                    return Ok(());
                };
                if live.pointer_mapping == Some(mapping) {
                    return Ok(());
                }
                live.pointer_mapping = Some(mapping);
                let guard_matches = live.input_backend.as_ref().is_some_and(|backend| {
                    self.input_guard_backend
                        .as_ref()
                        .is_some_and(|guard| guard.same_binding(backend))
                });
                if guard_matches {
                    eprintln!(
                        "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.pointer_mapping session={session} mapping={mapping:?}"
                    );
                    let reply = self
                        .input_guard
                        .as_mut()
                        .ok_or_else(|| anyhow::anyhow!("input guard closed"))?
                        .call(&crate::input_guard::Command::PointerMapping { mapping })
                        .await?;
                    anyhow::ensure!(
                        matches!(
                            reply,
                            crate::input_guard::Event::State { .. }
                                | crate::input_guard::Event::Released
                        ),
                        "REMOTE_DESKTOP_INPUT_GUARD_FAILED"
                    );
                }
            }
            PeerEvent::Channel {
                session,
                kind,
                channel,
            } => {
                if let Some(live) = self.live.get_mut(&session) {
                    live.channels.insert(kind, channel);
                    if kind == Channel::Control {
                        if let Some(payload) = live.capture_suspension.clone() {
                            live.reply(Channel::Control, capture_suspended_message(payload))
                                .await?;
                        }
                    }
                }
            }
            PeerEvent::Message {
                session,
                kind,
                bytes,
                received,
            } => {
                let queue_age = received.elapsed();
                if queue_age > Duration::from_millis(100) && kind != Channel::Pointer {
                    eprintln!(
                        "REMOTE_DESKTOP_INPUT_TRACE phase=service.queue_delayed session={session} kind={kind:?} queueMicros={}",
                        queue_age.as_micros()
                    );
                    self.notify_input_suspended(
                        &session,
                        "REMOTE_DESKTOP_INPUT_QUEUE_DELAYED",
                        Instant::now(),
                    )
                    .await?;
                    return Ok(());
                }
                let Some(live) = self.live.get_mut(&session) else {
                    return Ok(());
                };
                let message = match live.decoder.decode(kind, &bytes) {
                    Ok((message, _warning)) => message,
                    Err(_) if kind == Channel::Pointer => return Ok(()),
                    Err(_) => {
                        // Reject only this message. Malformed or oversized channel
                        // data must leave the control queue and media session intact;
                        // a client bug must not tear down video.
                        eprintln!("remote-desktop invalid channel message: {kind:?}");
                        return Ok(());
                    }
                };
                // Explicit diagnostic only: retain numeric correlation, never input
                // payloads. Bound output for the lifetime of this process.
                static TRACE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
                static TRACE_COUNT: std::sync::atomic::AtomicUsize =
                    std::sync::atomic::AtomicUsize::new(0);
                let trace_seq = if kind == Channel::Input
                    && *TRACE.get_or_init(|| std::env::var_os("G1_DESKTOP_INPUT_TRACE").is_some())
                    && TRACE_COUNT.fetch_add(1, Ordering::Relaxed) < 1024
                {
                    live.decoder.last_sequence(kind)
                } else {
                    None
                };
                if let Some(seq) = trace_seq {
                    eprintln!(
                        "desktop-input-trace received seq={seq} queueMicros={}",
                        received.elapsed().as_micros()
                    );
                }
                self.message(session, message, trace_seq).await?;
            }
        }
        Ok(())
    }
    async fn guard_state(
        &mut self,
        id: &str,
        expected: u64,
        reply: crate::input_guard::Event,
    ) -> anyhow::Result<bool> {
        match reply {
            crate::input_guard::Event::Suspended { cause } => {
                eprintln!(
                    "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.guard_state.suspended session={id} expectedEpoch={expected} cause={cause}"
                );
                let effects = self.registry.suspend_input(id, "guard-suspended")?;
                self.effects(id, effects).await;
                self.live
                    .get_mut(id)
                    .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                    .reply(
                        Channel::Control,
                        serde_json::json!({"type":"error","payload":{"code":cause.to_string()}}),
                    )
                    .await?;
                Ok(false)
            }
            crate::input_guard::Event::State {
                epoch: Some(current),
                ..
            } if current == expected => Ok(true),
            crate::input_guard::Event::State { epoch: None, .. } => {
                // Lease/backlog expiry is an input state transition, not a peer
                // crash. Reconcile the authority before publishing its snapshot.
                eprintln!(
                    "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.guard_state.suspended session={id} expectedEpoch={expected} reply=state_none"
                );
                let effects = self.registry.suspend_input(id, "guard-epoch-lost")?;
                self.effects(id, effects).await;
                Ok(false)
            }
            crate::input_guard::Event::Rejected => {
                // Lease/backlog expiry is an input state transition, not a peer
                // crash. Reconcile the authority before publishing its snapshot.
                eprintln!(
                    "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.guard_state.suspended session={id} expectedEpoch={expected} reply=rejected"
                );
                let effects = self.registry.suspend_input(id, "guard-rejected")?;
                self.effects(id, effects).await;
                Ok(false)
            }
            _ => anyhow::bail!("REMOTE_DESKTOP_INPUT_GUARD_FAILED"),
        }
    }
    async fn bind_input_for_viewer(&mut self, id: &str) -> anyhow::Result<bool> {
        let pointer_mapping = self.live.get(id).and_then(|live| live.pointer_mapping);
        let Some(backend) = self
            .live
            .get(id)
            .and_then(|live| live.input_backend.clone())
        else {
            return Ok(true);
        };
        if self.input_guard.is_none() {
            // A guard can exit after a native backend failure. The viewer
            // session and capture source may still be alive, so the next
            // resume must be able to spawn a fresh guard for the same binding
            // instead of permanently reusing a dead child process.
            let guard =
                crate::input_guard::Client::spawn(&component_executable()?, backend.clone())
                    .await?;
            self.input_guard = Some(guard);
            self.input_guard_backend = Some(backend.clone());
        }
        if self.input_guard_backend.as_ref() == Some(&backend) {
            return Ok(true);
        }
        let reply = self
            .input_guard
            .as_mut()
            .ok_or_else(|| anyhow::anyhow!("input guard closed"))?
            .call(&crate::input_guard::Command::Rebind {
                backend: backend.clone(),
            })
            .await?;
        match reply {
            crate::input_guard::Event::Released => {
                self.input_guard_backend = Some(backend);
                if let Some(mapping) = pointer_mapping {
                    let reply = self
                        .input_guard
                        .as_mut()
                        .ok_or_else(|| anyhow::anyhow!("input guard closed"))?
                        .call(&crate::input_guard::Command::PointerMapping { mapping })
                        .await?;
                    anyhow::ensure!(
                        matches!(
                            reply,
                            crate::input_guard::Event::State { .. }
                                | crate::input_guard::Event::Released
                        ),
                        "REMOTE_DESKTOP_INPUT_GUARD_FAILED"
                    );
                }
                Ok(true)
            }
            crate::input_guard::Event::Suspended { cause } => {
                let effects = self.registry.suspend_input(id, "guard-rebind")?;
                self.effects(id, effects).await;
                self.live
                    .get_mut(id)
                    .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                    .reply(
                        Channel::Control,
                        serde_json::json!({"type":"error","payload":{"code":cause.to_string()}}),
                    )
                    .await?;
                Ok(false)
            }
            _ => anyhow::bail!("REMOTE_DESKTOP_INPUT_GUARD_FAILED"),
        }
    }

    async fn resume_input(
        &mut self,
        id: &str,
        epoch: u64,
    ) -> anyhow::Result<Option<serde_json::Value>> {
        if !self.bind_input_for_viewer(id).await? {
            return Ok(None);
        }
        let reply = self
            .input_guard
            .as_mut()
            .ok_or_else(|| anyhow::anyhow!("input guard closed"))?
            .call(&crate::input_guard::Command::Arm { epoch })
            .await?;
        if !self.guard_state(id, epoch, reply).await? {
            return Ok(None);
        }
        if let Err(error) = self.registry.commit_input(id, epoch, Instant::now()) {
            eprintln!("REMOTE_DESKTOP_INPUT_TRACE phase=control.resume.commit_failed session={id} epoch={epoch} error={error}");
            self.input_guard
                .as_mut()
                .ok_or_else(|| anyhow::anyhow!("input guard closed"))?
                .call(&crate::input_guard::Command::Suspend)
                .await?;
            return Err(error.into());
        }
        if let Some(live) = self.live.get_mut(id) {
            live.input_suspension_notice_at = None;
            live.geometry_input_rearm_pending = false;
        }
        eprintln!(
            "REMOTE_DESKTOP_GEOMETRY_TRACE phase=control.resume.armed session={id} epoch={epoch}"
        );
        Ok(Some(
            serde_json::json!({"type":"input.resumed","payload":{"inputEpoch":epoch}}),
        ))
    }

    /// Re-establish a lease that was held before a geometry update. The caller
    /// has already released the previous epoch and pushed the replacement
    /// geometry into the guard, so `Arm` validates against what capture is
    /// producing now. Failure falls back to the normal recoverable suspension
    /// notice; it must never leave the controller waiting for an ACK.
    async fn rearm_input_after_geometry(&mut self, id: &str) -> anyhow::Result<bool> {
        let epoch = match self.registry.prepare_input(id, Instant::now()) {
            Ok(epoch) => epoch,
            Err(error) => {
                eprintln!(
                    "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.rearm.skipped session={id} error={error}"
                );
                return Ok(false);
            }
        };
        match self.resume_input(id, epoch).await {
            Ok(Some(message)) => {
                eprintln!(
                    "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.rearm.resumed session={id} epoch={epoch}"
                );
                self.live
                    .get_mut(id)
                    .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                    .reply(Channel::Control, message)
                    .await?;
                Ok(true)
            }
            // The guard replied with a recoverable error, or rejected the arm.
            // The caller publishes the authoritative geometry suspension.
            Ok(None) => Ok(false),
            Err(error) => {
                let Some(cause) = error.downcast_ref::<crate::error::BackendError>().copied()
                else {
                    return Err(error);
                };
                if cause == crate::error::BackendError::InputGuardFailed
                    || cause.is_recoverable_input_suspension()
                {
                    eprintln!(
                        "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.rearm.recoverable session={id} cause={cause}"
                    );
                    self.discard_input_guard().await;
                    let _ = self.suspend_input_after_guard_failure(id, cause).await?;
                    Ok(false)
                } else {
                    Err(error)
                }
            }
        }
    }

    async fn discard_input_guard(&mut self) {
        if let Some(mut guard) = self.input_guard.take() {
            // The child is normally already reaped when GuardDead was selected.
            // Closing stdin also makes an unexpectedly live-but-unresponsive
            // guard release native keys and exit. Never let cleanup block the
            // authority actor indefinitely.
            guard.close_pipe();
            if tokio::time::timeout(Duration::from_millis(500), guard.child.wait())
                .await
                .is_err()
            {
                // A guard stuck in a native call would otherwise survive the
                // component as an orphan process for every failed session.
                let _ = guard.child.start_kill();
                let _ = tokio::time::timeout(Duration::from_millis(500), guard.child.wait()).await;
            }
        }
        self.input_guard_backend = None;
    }

    /// Reconcile an input failure after the guard process is gone. The dead
    /// guard cannot acknowledge Suspend or release the local mirror, so update
    /// the registry and reply state directly without calling it again.
    async fn suspend_input_after_guard_failure(
        &mut self,
        id: &str,
        cause: crate::error::BackendError,
    ) -> anyhow::Result<serde_json::Value> {
        let owner = self
            .live
            .get(id)
            .map(|live| live.owner.clone())
            .ok_or_else(|| anyhow::anyhow!("peer closed"))?;
        let _ = self.registry.suspend_input(id, "guard-failed")?;
        self.effects(id, Effects::default()).await;
        if let Some(live) = self.live.get_mut(id) {
            live.control.input.lock().unwrap().release_all();
        }
        let session_revision = self.registry.snapshot(id, &owner)?.session_revision;
        Ok(input_suspended_notice(cause, session_revision))
    }

    /// Geometry changes invalidate the native input lease before capture is
    /// allowed to continue. Return whether a lease existed so every
    /// authoritative Some(epoch) -> None transition is observable by the
    /// controller, including guard-rejected transitional geometry.
    async fn suspend_input_for_geometry(
        &mut self,
        id: &str,
        owner: &Owner,
    ) -> anyhow::Result<bool> {
        if self.registry.snapshot(id, owner)?.input_epoch.is_none() {
            return Ok(false);
        }
        let effects = self.registry.suspend_input(id, "geometry-changing")?;
        self.effects(id, effects).await;
        Ok(true)
    }

    fn selected_window_target(&self, id: &str) -> bool {
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
        {
            self.selected_source.get(id).is_some_and(|(_, target)| {
                matches!(target, crate::platform::display::SourceTarget::Window(_))
            })
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
        {
            let _ = id;
            false
        }
    }

    async fn window_resize_failed(
        &mut self,
        id: &str,
        request_id: &str,
        code: &str,
    ) -> anyhow::Result<()> {
        let Some(live) = self.live.get_mut(id) else {
            return Ok(());
        };
        live.window_resize_inflight = false;
        live.reply(
            Channel::Control,
            window_resize_failed_message(request_id, code),
        )
        .await
    }

    async fn window_resize_failed_with_input_notice(
        &mut self,
        id: &str,
        request_id: &str,
        code: &str,
        input_was_held: bool,
    ) -> anyhow::Result<()> {
        // Source cleanup and the recovery signal are independent: a closed or
        // saturated control stream must not leave the client believing that its
        // previously armed input lease is still current.
        let reply = self.window_resize_failed(id, request_id, code).await;
        let notice = if input_was_held {
            self.notify_input_suspended(id, code, Instant::now()).await
        } else {
            Ok(())
        };
        reply.and(notice)
    }

    fn clear_window_resize_inflight(&mut self, id: &str) {
        if let Some(live) = self.live.get_mut(id) {
            live.window_resize_inflight = false;
        }
    }

    async fn window_resized(
        &mut self,
        id: &str,
        request_id: &str,
        mode: &str,
        geometry: crate::traits::Geometry,
    ) -> anyhow::Result<()> {
        let Some(live) = self.live.get_mut(id) else {
            return Ok(());
        };
        live.window_resize_inflight = false;
        live.reply(
            Channel::Control,
            window_resized_message(request_id, mode, geometry),
        )
        .await
    }

    async fn handle_window_resize(
        &mut self,
        id: &str,
        request: crate::channel::WindowResizeMessage,
        now: Instant,
    ) -> anyhow::Result<()> {
        let request_id = request.id().to_owned();
        let mode = request.mode();
        let target = match request {
            crate::channel::WindowResizeMessage::Preset { width, height, .. } => {
                crate::traits::WindowResizeTarget::Preset { width, height }
            }
            crate::channel::WindowResizeMessage::Viewport { width, height, .. } => {
                crate::traits::WindowResizeTarget::Viewport { width, height }
            }
        };
        let owner = self
            .live
            .get(id)
            .map(|live| live.owner.clone())
            .ok_or_else(|| anyhow::anyhow!("peer closed"))?;
        let snapshot = self.registry.snapshot(id, &owner)?;
        if !snapshot.is_controller {
            self.window_resize_failed(
                id,
                &request_id,
                &crate::error::BackendError::WindowResizeDenied.to_string(),
            )
            .await?;
            return Ok(());
        }
        if snapshot.phase != Phase::Active || snapshot.media_paused {
            self.window_resize_failed(id, &request_id, "REMOTE_DESKTOP_INVALID_STATE")
                .await?;
            return Ok(());
        }
        let supported = window_resize_target_supported(
            &self.window_resize,
            self.selected_window_target(id),
            &target,
        );
        if !supported {
            self.window_resize_failed(
                id,
                &request_id,
                &crate::error::BackendError::WindowResizeUnsupported.to_string(),
            )
            .await?;
            return Ok(());
        }
        let guard_matches = self.live.get(id).is_some_and(|live| {
            live.input_backend
                .as_ref()
                .is_some_and(|backend| backend.supports_window_resize())
                && live.input_backend.as_ref() == self.input_guard_backend.as_ref()
        });
        if !guard_matches || self.input_guard.is_none() {
            self.window_resize_failed(
                id,
                &request_id,
                &crate::error::BackendError::WindowResizeUnsupported.to_string(),
            )
            .await?;
            return Ok(());
        }
        let busy = self.live.get(id).is_some_and(|live| {
            window_resize_busy(
                live.window_resize_inflight,
                live.expected_window_geometry,
                now,
            )
        });
        if busy {
            self.window_resize_failed(id, &request_id, "REMOTE_DESKTOP_BUSY")
                .await?;
            return Ok(());
        }
        if let Some(live) = self.live.get_mut(id) {
            live.window_resize_inflight = true;
        }

        let input_was_held = match self.suspend_input_for_geometry(id, &owner).await {
            Ok(input_was_held) => input_was_held,
            Err(error) => {
                self.clear_window_resize_inflight(id);
                return Err(error);
            }
        };
        let reply = match self.input_guard.as_mut() {
            Some(guard) => {
                guard
                    .call(&crate::input_guard::Command::ResizeWindow { target })
                    .await
            }
            None => Err(crate::error::BackendError::InputGuardFailed.into()),
        };
        let reply = match reply {
            Ok(reply) => reply,
            Err(error) => {
                let cause = error
                    .downcast_ref::<crate::error::BackendError>()
                    .copied()
                    .unwrap_or(crate::error::BackendError::WindowResizeFailed);
                if cause == crate::error::BackendError::InputGuardFailed {
                    self.discard_input_guard().await;
                }
                self.window_resize_failed_with_input_notice(
                    id,
                    &request_id,
                    &window_resize_failure_code(cause),
                    input_was_held,
                )
                .await?;
                return Ok(());
            }
        };

        let geometry = match reply {
            crate::input_guard::Event::Resized { geometry } => geometry,
            crate::input_guard::Event::Suspended { cause } => {
                self.window_resize_failed_with_input_notice(
                    id,
                    &request_id,
                    &window_resize_failure_code(cause),
                    input_was_held,
                )
                .await?;
                return Ok(());
            }
            _ => {
                self.window_resize_failed_with_input_notice(
                    id,
                    &request_id,
                    &crate::error::BackendError::WindowResizeFailed.to_string(),
                    input_was_held,
                )
                .await?;
                return Ok(());
            }
        };
        if geometry.validate().is_err() {
            self.window_resize_failed_with_input_notice(
                id,
                &request_id,
                &crate::error::BackendError::WindowResizeFailed.to_string(),
                input_was_held,
            )
            .await?;
            return Ok(());
        }
        if self.registry.capture_geometry(id, geometry).is_err() {
            self.window_resize_failed_with_input_notice(
                id,
                &request_id,
                &crate::error::BackendError::WindowResizeFailed.to_string(),
                input_was_held,
            )
            .await?;
            return Ok(());
        }
        if let Some(backend) = self.input_guard_backend.as_mut() {
            backend.set_geometry(geometry);
        }
        if let Some(live) = self.live.get_mut(id) {
            live.window_resize_inflight = false;
            live.expected_window_geometry =
                Some((geometry, Instant::now() + WINDOW_RESIZE_CONFIRM_TIMEOUT));
            if let Some(backend) = live.input_backend.as_mut() {
                backend.set_geometry(geometry);
            }
        }
        let reply = self.window_resized(id, &request_id, mode, geometry).await;
        let notice = if input_was_held {
            self.notify_geometry_input_suspended(id, &owner).await
        } else {
            Ok(())
        };
        reply.and(notice)
    }

    async fn replay_capture_suspension(&mut self, id: &str) -> anyhow::Result<()> {
        let Some(payload) = self
            .live
            .get(id)
            .and_then(|live| live.capture_suspension.clone())
        else {
            return Ok(());
        };
        let Some(live) = self.live.get_mut(id) else {
            return Ok(());
        };
        live.reply(Channel::Control, capture_suspended_message(payload))
            .await
    }

    async fn notify_geometry_input_suspended(
        &mut self,
        id: &str,
        owner: &Owner,
    ) -> anyhow::Result<()> {
        let session_revision = self.registry.snapshot(id, owner)?.session_revision;
        eprintln!(
            "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.input_suspended.notice session={id} sessionRevision={session_revision}"
        );
        self.live
            .get_mut(id)
            .ok_or_else(|| anyhow::anyhow!("peer closed"))?
            .reply(
                Channel::Control,
                geometry_input_suspended_notice(session_revision),
            )
            .await
    }

    async fn notify_input_suspended(
        &mut self,
        id: &str,
        cause: &str,
        now: Instant,
    ) -> anyhow::Result<()> {
        let Some(live) = self.live.get(id) else {
            return Ok(());
        };
        if live.input_suspension_notice_at.is_some_and(|sent_at| {
            now.saturating_duration_since(sent_at) < STALE_INPUT_NOTICE_INTERVAL
        }) {
            return Ok(());
        }
        let owner = live.owner.clone();
        let has_live_epoch = match self.registry.snapshot(id, &owner) {
            Ok(snapshot) => snapshot.input_epoch.is_some(),
            Err(_) => return Ok(()),
        };
        let effects = if has_live_epoch {
            match self.registry.suspend_input(id, "suspension-notice") {
                Ok(effects) => effects,
                Err(_) => return Ok(()),
            }
        } else {
            Effects::default()
        };
        self.effects(id, effects).await;
        let session_revision = self.registry.snapshot(id, &owner)?.session_revision;
        if let Some(live) = self.live.get_mut(id) {
            live.input_suspension_notice_at = Some(now);
        }
        eprintln!(
            "REMOTE_DESKTOP_INPUT_TRACE phase=service.input_suspended session={id} cause={cause} sessionRevision={session_revision}"
        );
        self.live
            .get_mut(id)
            .ok_or_else(|| anyhow::anyhow!("peer closed"))?
            .reply(
                Channel::Control,
                input_suspended_notice_for_cause(cause, session_revision),
            )
            .await
    }

    async fn message(
        &mut self,
        id: String,
        message: Message,
        trace_seq: Option<u64>,
    ) -> anyhow::Result<()> {
        let now = Instant::now();
        let owner = self
            .live
            .get(&id)
            .map(|live| live.owner.clone())
            .ok_or_else(|| anyhow::anyhow!("peer closed"))?;
        match message {
            Message::Control(control) => match control {
                Control::RequestControl => {
                    let response = match self.registry.request_control(&id, now) {
                        Ok(previous) => {
                            if let Some(previous) = previous.filter(|previous| previous != &id) {
                                if let Some(live) = self.live.get_mut(&previous) {
                                    live.geometry_input_rearm_pending = false;
                                }
                                self.effects(
                                    &previous,
                                    Effects {
                                        release_input: true,
                                        ..Default::default()
                                    },
                                )
                                .await;
                            }
                            match self.registry.snapshot(&id, &owner) {
                                Ok(snapshot) => serde_json::json!({
                                    "type": "control.changed",
                                    "payload": {
                                        "isController": snapshot.is_controller,
                                        "controlRevision": snapshot.control_revision,
                                        "viewerCount": snapshot.viewer_count,
                                        "viewerSources": snapshot.viewer_sources
                                    }
                                }),
                                Err(error) => serde_json::json!({
                                    "type": "error",
                                    "payload": { "code": error.to_string() }
                                }),
                            }
                        }
                        Err(error) => serde_json::json!({
                            "type": "error",
                            "payload": { "code": error.to_string() }
                        }),
                    };
                    self.live
                        .get_mut(&id)
                        .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                        .reply(Channel::Control, response)
                        .await?;
                }
                Control::Resume(resume) => {
                    let snapshot = self.registry.snapshot(&id, &owner)?;
                    eprintln!(
                        "REMOTE_DESKTOP_GEOMETRY_TRACE phase=control.resume session={id} requestedRevision={:?} snapshotRevision={} currentEpoch={:?}",
                        resume.session_revision,
                        snapshot.session_revision,
                        self.registry.live_input_epoch(&id, now)
                    );
                    let response = match self.registry.live_input_epoch(&id, now) {
                        Some(epoch) => {
                            serde_json::json!({"type":"input.resumed","payload":{"inputEpoch":epoch}})
                        }
                        None => {
                            let window_target =
                                self.selected_source.get(&id).is_some_and(|(_, target)| {
                                    matches!(
                                        target,
                                        crate::platform::display::SourceTarget::Window(_)
                                    )
                                });
                            let revision_valid = !window_target
                                || resume.session_revision == Some(snapshot.session_revision);
                            match if revision_valid {
                                self.registry.prepare_input(&id, now)
                            } else {
                                Err(crate::session::Error::StaleEpoch)
                            } {
                                Ok(epoch) => {
                                    match self.resume_input(&id, epoch).await {
                                        Ok(Some(response)) => response,
                                        Ok(None) => {
                                            eprintln!("REMOTE_DESKTOP_INPUT_TRACE phase=control.resume.not_armed session={id} epoch={epoch}");
                                            return Ok(());
                                        }
                                        Err(error) => {
                                            eprintln!("REMOTE_DESKTOP_INPUT_TRACE phase=control.resume.arm_failed session={id} epoch={epoch} backend={:?}", error.downcast_ref::<crate::error::BackendError>());
                                            let Some(cause) = error
                                                .downcast_ref::<crate::error::BackendError>()
                                                .copied()
                                            else {
                                                return Err(error);
                                            };
                                            // A dead guard is restartable while the
                                            // selected source is still alive. Publish
                                            // the authoritative suspension so the
                                            // controller retries with a fresh guard
                                            // instead of waiting for an ACK that can
                                            // never arrive.
                                            if cause == crate::error::BackendError::InputGuardFailed
                                                || cause.is_recoverable_input_suspension()
                                            {
                                                eprintln!(
                                                    "REMOTE_DESKTOP_GEOMETRY_TRACE phase=control.resume.recoverable session={id} cause={cause}"
                                                );
                                                self.discard_input_guard().await;
                                                self.suspend_input_after_guard_failure(&id, cause)
                                                    .await?
                                            } else {
                                                return Err(error);
                                            }
                                        }
                                    }
                                }
                                Err(e) => {
                                    eprintln!(
                                        "REMOTE_DESKTOP_INPUT_TRACE phase=control.resume.rejected session={id} error={e} state={:?} revision={} revisionValid={revision_valid} controller={} mediaPaused={}",
                                        snapshot.phase, snapshot.session_revision, snapshot.is_controller, snapshot.media_paused
                                    );
                                    serde_json::json!({"type":"error","payload":{"code":e.to_string()}})
                                }
                            }
                        }
                    };
                    let reply_type = response["type"].as_str().unwrap_or("unknown").to_owned();
                    let peer = self
                        .live
                        .get_mut(&id)
                        .ok_or_else(|| anyhow::anyhow!("peer closed"))?;
                    let transport = peer.reply_transport(Channel::Control);
                    let result = peer.reply(Channel::Control, response).await;
                    eprintln!("REMOTE_DESKTOP_INPUT_TRACE phase=control.resume.reply session={id} type={reply_type} transport={transport} queued={}", transport != "none" && result.is_ok());
                    result?;
                }
                Control::Suspend => {
                    eprintln!(
                        "REMOTE_DESKTOP_GEOMETRY_TRACE phase=control.suspend session={id} currentEpoch={:?}",
                        self.registry.live_input_epoch(&id, now)
                    );
                    let effects = self.registry.suspend_input(&id, "viewer-suspend")?;
                    self.effects(&id, effects).await;
                    if let Some(live) = self.live.get_mut(&id) {
                        live.geometry_input_rearm_pending = false;
                    }
                    self.live
                        .get_mut(&id)
                        .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                        .reply(
                            Channel::Control,
                            serde_json::json!({"type":"input.suspended"}),
                        )
                        .await?;
                }
                Control::Alive(epoch) => {
                    eprintln!(
                        "REMOTE_DESKTOP_INPUT_TRACE phase=service.alive.received session={id} epoch={}",
                        epoch.input_epoch
                    );
                    match self.registry.input_alive(&id, epoch.input_epoch, now) {
                        Ok(()) => {
                            let reply = self
                                .input_guard
                                .as_mut()
                                .ok_or_else(|| anyhow::anyhow!("input guard closed"))?
                                .call(&crate::input_guard::Command::Alive {
                                    epoch: epoch.input_epoch,
                                })
                                .await?;
                            let accepted = self.guard_state(&id, epoch.input_epoch, reply).await?;
                            eprintln!(
                                "REMOTE_DESKTOP_INPUT_TRACE phase=service.alive.result session={id} epoch={} accepted={accepted}",
                                epoch.input_epoch
                            );
                            if !accepted {
                                return Ok(());
                            }
                        }
                        Err(crate::session::Error::StaleEpoch) => {
                            // Input liveness is intentionally short. Expiry must
                            // release the stored authority before publishing the
                            // suspension; otherwise the follow-up resume sees the
                            // expired epoch as merely present and cannot rearm.
                            if self.registry.live_input_epoch(&id, now).is_none() {
                                let effects =
                                    self.registry.suspend_input(&id, "stale-heartbeat")?;
                                self.effects(&id, effects).await;
                            }
                            let session_revision =
                                self.registry.snapshot(&id, &owner)?.session_revision;
                            self.live
                                .get_mut(&id)
                                .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                                .reply(
                                    Channel::Control,
                                    input_suspended_notice(
                                        crate::error::BackendError::InputLeaseExpired,
                                        session_revision,
                                    ),
                                )
                                .await?;
                        }
                        Err(error) => return Err(error.into()),
                    }
                }
                Control::Visibility { hidden } => {
                    let effects = self.registry.visibility(&id, hidden, now);
                    eprintln!("REMOTE_DESKTOP_INPUT_TRACE phase=control.visibility session={id} hidden={hidden} accepted={}", effects.is_ok());
                    let effects = effects?;
                    self.effects(&id, effects).await;
                    if hidden {
                        if let Some(live) = self.live.get_mut(&id) {
                            live.geometry_input_rearm_pending = false;
                        }
                    }
                }
                Control::Keyframe => {
                    self.live
                        .get(&id)
                        .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                        .control
                        .idr
                        .store(true, Ordering::SeqCst);
                }
                Control::Metrics => {
                    let metrics = self
                        .live
                        .get(&id)
                        .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                        .peer
                        .metrics();
                    self.live
                        .get_mut(&id)
                        .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                        .reply(
                            Channel::Control,
                            serde_json::json!({
                                "type":"stream.metrics.report",
                                "payload":metrics
                            }),
                        )
                        .await?;
                }
                Control::TransportUpgrade => {
                    self.upgrade_transport(&id).await?;
                }
                Control::StreamResolution {
                    max_width,
                    max_height,
                    max_frame_rate,
                    capture_precision,
                } => {
                    let resolution = match (max_width, max_height) {
                        (None, None) => None,
                        (Some(width), Some(height))
                            if (160..=16_384).contains(&width)
                                && (90..=16_384).contains(&height) =>
                        {
                            Some((width, height))
                        }
                        _ => {
                            self.live
                                .get_mut(&id)
                                .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                                .reply(
                                    Channel::Control,
                                    serde_json::json!({
                                        "type":"error",
                                        "payload":{"code":"REMOTE_DESKTOP_INVALID_REQUEST"}
                                    }),
                                )
                                .await?;
                            return Ok(());
                        }
                    };
                    if max_frame_rate.is_some_and(|fps| !(1..=120).contains(&fps)) {
                        self.live
                            .get_mut(&id)
                            .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                            .reply(
                                Channel::Control,
                                serde_json::json!({
                                    "type":"error",
                                    "payload":{"code":"REMOTE_DESKTOP_INVALID_REQUEST"}
                                }),
                            )
                            .await?;
                        return Ok(());
                    }
                    self.live
                        .get(&id)
                        .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                        .control
                        .set_stream_limits(resolution, max_frame_rate);
                    self.live
                        .get(&id)
                        .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                        .control
                        .set_capture_precision(capture_precision);
                    self.live
                        .get_mut(&id)
                        .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                        .reply(
                            Channel::Control,
                            serde_json::json!({
                                "type":"stream.resolution",
                                "payload":{
                                    "maxWidth":max_width,
                                    "maxHeight":max_height,
                                    "maxFrameRate":max_frame_rate,
                                    "capturePrecision":capture_precision
                                }
                            }),
                        )
                        .await?;
                }
                Control::WindowResizeMessage(request) => {
                    self.handle_window_resize(&id, request, now).await?;
                }
                Control::Stop => {
                    let effects = self.registry.stop(&id, &owner, now)?;
                    self.effects(&id, effects).await;
                }
                Control::Clipboard { enabled } => {
                    // Negotiation gates the whole native clipboard boundary,
                    // including worker creation and OS clipboard initialization.
                    let requested = enabled;
                    let enabled = requested
                        && self
                            .live
                            .get(&id)
                            .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                            .peer
                            .clipboard_supported(&id)
                            .await;
                    let native = if enabled && self.mode != crate::capture::Mode::Synthetic {
                        let (display, authority) = self.input_environment();
                        crate::clipboard::Client::spawn(
                            &component_executable()?,
                            display,
                            authority,
                        )
                        .await
                        .inspect_err(|_| {
                            eprintln!(
                                "REMOTE_DESKTOP_CLIPBOARD_TRACE phase=worker.failed session={id}"
                            );
                        })
                        .ok()
                    } else {
                        None
                    };
                    let live = self
                        .live
                        .get_mut(&id)
                        .ok_or_else(|| anyhow::anyhow!("peer closed"))?;
                    live.clipboard_enabled = enabled
                        && (self.mode == crate::capture::Mode::Synthetic || native.is_some());
                    live.native_clipboard = if live.clipboard_enabled { native } else { None };
                    if live.clipboard_enabled {
                        live.seed_clipboard_baseline().await;
                    } else {
                        live.clipboard.clear();
                        live.clipboard_baseline_ready = false;
                    }
                    eprintln!("REMOTE_DESKTOP_CLIPBOARD_TRACE phase=enable session={id} seq={:?} requested={requested} negotiated={enabled} worker={} baseline={} enabled={} clipboardTransport={}", live.decoder.last_sequence(Channel::Control), live.native_clipboard.is_some(), live.clipboard_baseline_ready, live.clipboard_enabled, live.reply_transport(Channel::Clipboard));
                    live.clipboard_reply(Channel::Control, serde_json::json!({"type":"clipboard.enabled","payload":{"enabled":live.clipboard_enabled}})).await?;
                }
            },
            Message::Input(input) => {
                let epoch = input.epoch();
                if let crate::channel::Input::Button(button) = &input {
                    eprintln!(
                        "REMOTE_DESKTOP_INPUT_TRACE phase=service.button.received session={id} epoch={} button={} down={} x={:.4} y={:.4}",
                        button.input_epoch, button.button, button.down, button.x, button.y
                    );
                }
                if let Err(error) = self.registry.check_epoch(&id, epoch, now) {
                    if let crate::channel::Input::Button(button) = &input {
                        eprintln!(
                            "REMOTE_DESKTOP_INPUT_TRACE phase=service.button.rejected session={id} epoch={} button={} down={} currentEpoch={:?} error={error}",
                            button.input_epoch,
                            button.button,
                            button.down,
                            self.registry.live_input_epoch(&id, now)
                        );
                    }
                    static INPUT_REJECTED: AtomicUsize = AtomicUsize::new(0);
                    if input_trace_sample(&INPUT_REJECTED) {
                        eprintln!(
                            "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.input.rejected session={id} receivedEpoch={epoch} currentEpoch={:?} error={error}",
                            self.registry.live_input_epoch(&id, now)
                        );
                    }
                    if error == crate::session::Error::StaleEpoch {
                        self.notify_input_suspended(&id, "REMOTE_DESKTOP_STALE_EPOCH", now)
                            .await?;
                    }
                } else {
                    let reply = self
                        .input_guard
                        .as_mut()
                        .ok_or_else(|| anyhow::anyhow!("input guard closed"))?
                        .call(&crate::input_guard::Command::Input {
                            event: input.clone(),
                        })
                        .await?;
                    if let Some(seq) = trace_seq {
                        if let crate::input_guard::Event::State {
                            epoch,
                            interactions,
                            ..
                        } = &reply
                        {
                            eprintln!("desktop-input-trace applied seq={seq} armed={} interactions={interactions}", epoch.is_some());
                        } else {
                            eprintln!("desktop-input-trace rejected seq={seq}");
                        }
                    }
                    let accepted = self.guard_state(&id, epoch, reply).await?;
                    if let crate::channel::Input::Button(button) = &input {
                        eprintln!(
                            "REMOTE_DESKTOP_INPUT_TRACE phase=service.button.result session={id} epoch={} button={} down={} accepted={accepted}",
                            button.input_epoch, button.button, button.down
                        );
                    }
                    if !accepted {
                        return Ok(());
                    }
                    self.live
                        .get(&id)
                        .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                        .control
                        .input
                        .lock()
                        .unwrap()
                        .apply(&input);
                    if matches!(input, crate::channel::Input::Text(_)) {
                        self.live
                            .get_mut(&id)
                            .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                            .reply(Channel::Input, serde_json::json!({"type":"text.committed","payload":{"inputEpoch":input.epoch()}}))
                            .await?;
                    }
                }
            }
            Message::Pointer(pointer) => {
                static POINTER_RECEIVED: AtomicUsize = AtomicUsize::new(0);
                if input_trace_sample(&POINTER_RECEIVED) {
                    eprintln!(
                        "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.pointer.received session={id} epoch={} x={:.4} y={:.4}",
                        pointer.input_epoch, pointer.x, pointer.y
                    );
                }
                if let Err(error) = self.registry.check_epoch(&id, pointer.input_epoch, now) {
                    static POINTER_REJECTED: AtomicUsize = AtomicUsize::new(0);
                    if input_trace_sample(&POINTER_REJECTED) {
                        eprintln!(
                            "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.pointer.rejected session={id} receivedEpoch={} currentEpoch={:?} error={error}",
                            pointer.input_epoch,
                            self.registry.live_input_epoch(&id, now)
                        );
                    }
                    if error == crate::session::Error::StaleEpoch {
                        self.notify_input_suspended(&id, "REMOTE_DESKTOP_STALE_EPOCH", now)
                            .await?;
                    }
                } else {
                    let reply = self
                        .input_guard
                        .as_mut()
                        .ok_or_else(|| anyhow::anyhow!("input guard closed"))?
                        .call(&crate::input_guard::Command::Pointer {
                            event: pointer.clone(),
                        })
                        .await?;
                    let accepted = self.guard_state(&id, pointer.input_epoch, reply).await?;
                    if input_trace_sample(&POINTER_RECEIVED) {
                        eprintln!(
                            "REMOTE_DESKTOP_INPUT_TRACE phase=service.pointer.result session={id} epoch={} x={:.4} y={:.4} accepted={accepted}",
                            pointer.input_epoch, pointer.x, pointer.y
                        );
                    }
                    if !accepted {
                        return Ok(());
                    }
                    self.live
                        .get(&id)
                        .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                        .control
                        .input
                        .lock()
                        .unwrap()
                        .pointer(&pointer);
                }
            }
            Message::Clipboard(clipboard) => {
                let controller = self.registry.snapshot(&id, &owner)?.is_controller;
                let live = self
                    .live
                    .get_mut(&id)
                    .ok_or_else(|| anyhow::anyhow!("peer closed"))?;
                let (operation, bytes) = match &clipboard {
                    Clipboard::Write { text } => ("write", text.len()),
                    Clipboard::Read => ("read", 0),
                };
                eprintln!("REMOTE_DESKTOP_CLIPBOARD_TRACE phase=request session={id} seq={:?} operation={operation} bytes={bytes} controller={controller} enabled={} worker={}", live.decoder.last_sequence(Channel::Clipboard), live.clipboard_enabled, live.native_clipboard.is_some());
                if !controller || !live.clipboard_enabled {
                    return Ok(());
                }
                let command = match &clipboard {
                    Clipboard::Write { text } => {
                        crate::clipboard::Command::Write { text: text.clone() }
                    }
                    Clipboard::Read => crate::clipboard::Command::Read,
                };
                let native_reply = if let Some(native) = live.native_clipboard.as_mut() {
                    Some(native.call(&command).await)
                } else {
                    None
                };
                let mut worker_failed = false;
                let response = if let Some(reply) = native_reply {
                    match reply {
                        Ok(crate::clipboard::Reply::Written) => {
                            if let Clipboard::Write { text } = &clipboard {
                                live.clipboard = text.clone();
                            }
                            live.clipboard_baseline_ready = true;
                            serde_json::json!({"type":"clipboard.written"})
                        }
                        Ok(crate::clipboard::Reply::Text { text }) => {
                            live.clipboard = text.clone();
                            live.clipboard_baseline_ready = true;
                            serde_json::json!({"type":"clipboard.text","payload":{"text":text}})
                        }
                        Err(_) => {
                            eprintln!("REMOTE_DESKTOP_CLIPBOARD_COMMAND_FAILED session={id} operation={operation}");
                            live.clipboard_enabled = false;
                            live.native_clipboard = None;
                            live.clipboard.clear();
                            live.clipboard_baseline_ready = false;
                            worker_failed = true;
                            serde_json::json!({"type":"error","payload":{"code":"REMOTE_DESKTOP_CLIPBOARD_UNAVAILABLE"}})
                        }
                        _ => {
                            serde_json::json!({"type":"error","payload":{"code":"REMOTE_DESKTOP_CLIPBOARD_UNAVAILABLE"}})
                        }
                    }
                } else {
                    match clipboard {
                        Clipboard::Write { text } => {
                            live.clipboard = text;
                            serde_json::json!({"type":"clipboard.written"})
                        }
                        Clipboard::Read => {
                            serde_json::json!({"type":"clipboard.text","payload":{"text":live.clipboard}})
                        }
                    }
                };
                live.clipboard_reply(Channel::Clipboard, response).await?;
                if worker_failed {
                    live.clipboard_reply(
                        Channel::Control,
                        serde_json::json!({"type":"clipboard.enabled","payload":{"enabled":false}}),
                    )
                    .await?;
                }
            }
        }
        Ok(())
    }

    /// The browser and OS clipboard APIs do not expose portable change events.
    /// Poll only this native adapter boundary so unchanged text never crosses
    /// the wire and a write from the controller does not echo back.
    async fn poll_clipboards(&mut self) {
        let ids = self.live.keys().cloned().collect::<Vec<_>>();
        for id in ids {
            let Some(live) = self.live.get_mut(&id) else {
                continue;
            };
            if !live.clipboard_enabled || live.native_clipboard.is_none() {
                continue;
            }
            let reply = match live.native_clipboard.as_mut() {
                Some(native) => native.call(&crate::clipboard::Command::Read).await,
                None => continue,
            };
            let text = match reply {
                Ok(crate::clipboard::Reply::Text { text }) => text,
                Ok(_) => continue,
                Err(_) => {
                    eprintln!("REMOTE_DESKTOP_CLIPBOARD_POLL_FAILED session={id} phase=read");
                    live.clipboard_enabled = false;
                    live.native_clipboard = None;
                    live.clipboard.clear();
                    live.clipboard_baseline_ready = false;
                    let _ = live
                        .clipboard_reply(
                            Channel::Clipboard,
                            serde_json::json!({"type":"error","payload":{"code":"REMOTE_DESKTOP_CLIPBOARD_UNAVAILABLE"}}),
                        )
                        .await;
                    let _ = live
                        .clipboard_reply(
                            Channel::Control,
                            serde_json::json!({"type":"clipboard.enabled","payload":{"enabled":false}}),
                        )
                        .await;
                    continue;
                }
            };
            if !live.clipboard_baseline_ready {
                live.clipboard = text;
                live.clipboard_baseline_ready = true;
                continue;
            };
            let Some(text) = changed_clipboard_text(&live.clipboard, &text) else {
                continue;
            };
            if live.fallback_control.is_none() && !live.channels.contains_key(&Channel::Clipboard) {
                continue;
            }
            if live
                .clipboard_reply(
                    Channel::Clipboard,
                    serde_json::json!({"type":"clipboard.text","payload":{"text":text}}),
                )
                .await
                .is_ok()
            {
                live.clipboard = text;
            }
        }
    }
    /// A renewed credential is committed only after the component observes the
    /// replacement ICE generation connected. Ordinary recoveries keep the old
    /// deadline and do not advance the renewal proof.
    fn recover_transport(&mut self, id: &str, now: Instant) -> anyhow::Result<()> {
        let pending = self
            .live
            .get(id)
            .is_some_and(|live| live.ice_restart_pending);
        if !pending {
            self.registry.ice_recovered(id, now)?;
            return Ok(());
        }
        self.registry.transport_recovered(id, now)?;
        if let Some(live) = self.live.get_mut(id) {
            live.ice_restart_pending = false;
            if let Some(expires_at) = live.pending_ice_expires_at.take() {
                live.ice_expires_at = Some(expires_at);
            }
        }
        Ok(())
    }
}

pub async fn serve(stream: LocalIpcStream, synthetic: bool) -> anyhow::Result<()> {
    serve_mode(
        stream,
        if synthetic {
            crate::capture::Mode::Synthetic
        } else {
            crate::capture::Mode::Control
        },
    )
    .await
}
pub async fn serve_mode(stream: LocalIpcStream, mode: crate::capture::Mode) -> anyhow::Result<()> {
    serve_mode_with_cursor(stream, mode, true).await
}
pub async fn serve_mode_with_cursor(
    stream: LocalIpcStream,
    mode: crate::capture::Mode,
    show_cursor: bool,
) -> anyhow::Result<()> {
    serve_mode_with_cursor_and_source_salt(stream, mode, show_cursor, None).await
}
pub async fn serve_mode_with_cursor_and_source_salt(
    mut stream: LocalIpcStream,
    mode: crate::capture::Mode,
    show_cursor: bool,
    source_salt: Option<String>,
) -> anyhow::Result<()> {
    let (events, mut peer_events) = mpsc::channel(32);
    let mut fallback = if mode == crate::capture::Mode::Control {
        None
    } else {
        crate::fallback_server::start().await.ok()
    };
    let (fallback_url, fallback_token, mut fallback_events) = match fallback.take() {
        Some(server) => (server.url, server.token, server.events),
        None => (String::new(), String::new(), mpsc::channel(1).1),
    };
    let mut capability = crate::preflight::probe(mode, show_cursor);
    capability.fallback = if fallback_url.is_empty() {
        controlled_instance_protocol::RemoteDesktopFallbackCapabilities::unavailable(
            "REMOTE_DESKTOP_FALLBACK_UNAVAILABLE",
        )
    } else {
        controlled_instance_protocol::RemoteDesktopFallbackCapabilities::ready()
    };
    let mut service = Service {
        registry: Registry::new(),
        live: HashMap::new(),
        input_guard: None,
        input_guard_backend: None,
        mode,
        show_cursor,
        source_salt: source_salt.unwrap_or_else(crate::session::secret),
        window_resize: capability.features.window_resize.clone(),
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
        catalog: None,
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
        display_catalog: None,
        pending_source: HashMap::new(),
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
        selected_source: HashMap::new(),
        #[cfg(target_os = "linux")]
        surface: None,
        events,
        fallbacks: HashMap::new(),
    };
    framing::write(
        &mut stream,
        &Welcome {
            protocol_version: IPC_VERSION.into(),
            boot_id: service.registry.boot_id().into(),
            capability,
            fallback_url,
            fallback_token,
        },
    )
    .await?;
    let (mut reader, mut writer) = tokio::io::split(stream);
    let (tx, mut rx) = mpsc::channel::<Request>(8);
    let (out, mut outgoing) = mpsc::channel(16);
    let mut tasks = JoinSet::new();
    tasks.spawn(async move {
        while let Ok(Some(r)) = framing::read(&mut reader).await {
            if tx.send(r).await.is_err() {
                break;
            }
        }
    });
    let (writer_done, writer_finished) = tokio::sync::oneshot::channel();
    tasks.spawn(async move {
        while let Some(packet) = outgoing.recv().await {
            if !matches!(
                tokio::time::timeout(Duration::from_secs(5), framing::write(&mut writer, &packet))
                    .await,
                Ok(Ok(()))
            ) {
                break;
            }
        }
        let _ = writer_done.send(());
    });
    let result = async {
        let mut clipboard_poll = tokio::time::interval(Duration::from_millis(500));
        clipboard_poll.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        clipboard_poll.tick().await;
        loop {
            let deadline = [
                service.registry.next_deadline(),
                service
                    .live
                    .values()
                    .filter_map(|live| live.ice_expires_at)
                    .min(),
            ]
            .into_iter()
            .flatten()
            .min();
            let wait = async {
                if let Some(d) = deadline {
                    tokio::time::sleep_until(d.into()).await;
                } else {
                    std::future::pending::<()>().await;
                }
            };
            enum Input {
                Request(Option<Request>),
                Peer(PeerEvent),
                Deadline,
                Closed,
                GuardDead,
                Fallback(FallbackEvent),
                ClipboardPoll,
                #[cfg(target_os = "linux")]
                SurfaceDead,
            }
            let guard_exit = async {
                if let Some(guard) = service.input_guard.as_mut() {
                    let _ = guard.child.wait().await;
                } else {
                    std::future::pending::<()>().await;
                }
            };
            #[cfg(target_os = "linux")]
            let surface_exit = async {
                if let Some(surface) = service.surface.as_mut() {
                    let _ = surface.child.wait().await;
                } else {
                    std::future::pending::<()>().await;
                }
            };
            #[cfg(not(target_os = "linux"))]
            let surface_exit = std::future::pending::<()>();
            let input = tokio::select! {
                _=surface_exit=>{
                    #[cfg(target_os = "linux")]
                    { Input::SurfaceDead }
                    #[cfg(not(target_os = "linux"))]
                    { Input::Closed }
                },
                r=rx.recv()=>Input::Request(r),
                _=guard_exit=>Input::GuardDead,
                Some(event)=peer_events.recv()=>Input::Peer(event),
                Some(event)=fallback_events.recv()=>Input::Fallback(event),
                _=clipboard_poll.tick()=>Input::ClipboardPoll,
                _=wait=>Input::Deadline,
                _=out.closed()=>Input::Closed,
            };
            let expired_ice = service
                .live
                .values()
                .filter(|live| live.ice_expires_at.is_some_and(|at| at <= Instant::now()))
                .map(|live| live.id.clone())
                .collect::<Vec<_>>();
            for id in expired_ice {
                service.fail(&id).await;
            }
            let effects = service.registry.tick(Instant::now());
            for (id, effects) in effects {
                service.effects(&id, effects).await;
            }
            let mut response = None;
            let mut shutdown = false;
            match input {
                Input::Request(Some(r)) => {
                    shutdown = r.boot_id == service.registry.boot_id()
                        && !r.request_id.is_empty()
                        && matches!(r.command, Command::Shutdown);
                    let result = service.command(&r).await;
                    response = Some(Response {
                        request_id: r.request_id,
                        boot_id: service.registry.boot_id().into(),
                        result,
                    });
                }
                Input::Request(None) | Input::Closed => break,
                Input::Fallback(event) => {
                    service.fallback_event(event).await?;
                }
                Input::ClipboardPoll => service.poll_clipboards().await,
                Input::Peer(event) => {
                    let id = match &event {
                        PeerEvent::Connected(id)
                        | PeerEvent::Disconnected(id)
                        | PeerEvent::Failed(id)
                        | PeerEvent::Recovering(id)
                        | PeerEvent::Recovered(id) => id.clone(),
                        PeerEvent::Channel { session, .. }
                        | PeerEvent::Message { session, .. }
                        | PeerEvent::BackendFailed { session, .. }
                        | PeerEvent::CaptureSuspended { session, .. }
                        | PeerEvent::CaptureResumed { session }
                        | PeerEvent::PointerMapping { session, .. }
                        | PeerEvent::GeometryChanged { session, .. }
                        | PeerEvent::GeometryUnstable { session, .. } => session.clone(),
                    };
                    if let Err(error) = service.event(event).await {
                        eprintln!("REMOTE_DESKTOP_CHANNEL_FAILED");
                        eprintln!(
                            "REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.event_error session={id} error={error:?}"
                        );
                        if let Some(cause) = error.downcast_ref::<crate::error::BackendError>() {
                            service.fail_backend(&id, *cause).await;
                        } else {
                            service.fail(&id).await;
                        }
                    }
                }
                Input::GuardDead => {
                    eprintln!("REMOTE_DESKTOP_GEOMETRY_TRACE phase=service.guard_dead");
                    let cause = match service.input_guard.as_mut() {
                        Some(guard) => guard.exited_cause().await,
                        None => continue,
                    };
                    // The child is already reaped by the select arm. Invalidate
                    // the service-owned handle before notifying sessions so the
                    // next reservation can spawn a guard for the same source.
                    service.discard_input_guard().await;
                    let ids = service.live.keys().cloned().collect::<Vec<_>>();
                    if cause.is_recoverable_input_suspension() {
                        for id in ids {
                            let notice = service
                                .suspend_input_after_guard_failure(&id, cause)
                                .await?;
                            service
                                .live
                                .get_mut(&id)
                                .ok_or_else(|| anyhow::anyhow!("peer closed"))?
                                .reply(Channel::Control, notice)
                                .await?;
                        }
                    } else {
                        for id in ids {
                            service.fail_backend(&id, cause).await;
                        }
                    }
                }
                #[cfg(target_os = "linux")]
                Input::SurfaceDead => {
                    // The next reservation must create a fresh owned surface;
                    // never reconnect capture/input to a dead display.
                    service.surface.take();
                    let ids = service.live.keys().cloned().collect::<Vec<_>>();
                    for id in ids {
                        service.fail(&id).await;
                    }
                }
                Input::Deadline => {}
            }
            let boot_id = service.registry.boot_id().to_owned();
            for snapshot in service.registry.drain_events() {
                out.try_send(Packet::Event(SessionEvent {
                    boot_id: boot_id.clone(),
                    snapshot,
                }))
                .map_err(|_| anyhow::anyhow!("host event backpressure"))?;
            }
            if let Some(response) = response {
                out.try_send(Packet::Response(response))
                    .map_err(|_| anyhow::anyhow!("host response backpressure"))?;
            }
            if shutdown {
                break;
            }
        }
        Ok::<(), anyhow::Error>(())
    }
    .await;
    for (_, live) in service.live.drain() {
        live.control.input.lock().unwrap().release_all();
        live.peer.close().await;
    }
    if let Some(guard) = service.input_guard.take() {
        let _ = guard.close().await;
    }
    service.input_guard_backend = None;
    #[cfg(target_os = "linux")]
    if let Some(surface) = service.surface.take() {
        let _ = surface.close().await;
    }
    drop(out);
    let _ = tokio::time::timeout(Duration::from_secs(5), writer_finished).await;
    result
}

fn component_executable() -> anyhow::Result<std::path::PathBuf> {
    #[cfg(target_os = "linux")]
    {
        // Execute this owned image, even if its on-disk path was atomically
        // replaced. Resolving the current path could mix worker versions or
        // fail with ENOENT after a diagnostic Cargo rebuild.
        Ok(std::path::PathBuf::from("/proc/self/exe"))
    }
    #[cfg(not(target_os = "linux"))]
    {
        Ok(std::env::current_exe()?)
    }
}

fn input_suspended_notice(
    cause: crate::error::BackendError,
    session_revision: u64,
) -> serde_json::Value {
    input_suspended_notice_for_cause(&cause.to_string(), session_revision)
}

fn input_suspended_notice_for_cause(cause: &str, session_revision: u64) -> serde_json::Value {
    serde_json::json!({
        "type": "input.suspended",
        "payload": {
            "cause": cause,
            "recoverable": true,
            "sessionRevision": session_revision,
        }
    })
}

fn capture_suspended_notice(cause: crate::error::BackendError) -> serde_json::Value {
    serde_json::json!({
        "cause": cause.to_string(),
        "recoverable": true,
    })
}

fn capture_suspended_message(payload: serde_json::Value) -> serde_json::Value {
    serde_json::json!({
        "type": "stream.suspended",
        "payload": payload,
    })
}

fn geometry_input_suspended_notice(session_revision: u64) -> serde_json::Value {
    input_suspended_notice(
        crate::error::BackendError::GeometryChanged,
        session_revision,
    )
}

fn window_resize_failure_code(cause: crate::error::BackendError) -> String {
    match cause {
        crate::error::BackendError::WindowResizeUnsupported => {
            crate::error::BackendError::WindowResizeUnsupported.to_string()
        }
        crate::error::BackendError::WindowResizeDenied => {
            crate::error::BackendError::WindowResizeDenied.to_string()
        }
        _ => crate::error::BackendError::WindowResizeFailed.to_string(),
    }
}

fn window_resize_target_supported(
    capability: &controlled_instance_protocol::RemoteDesktopWindowResize,
    is_window_target: bool,
    target: &crate::traits::WindowResizeTarget,
) -> bool {
    capability.available
        && is_window_target
        && match target {
            crate::traits::WindowResizeTarget::Preset { width, height } => capability
                .presets
                .iter()
                .any(|preset| preset.width == *width && preset.height == *height),
            crate::traits::WindowResizeTarget::Viewport { .. } => capability.fit_to_viewport,
        }
}

fn window_resized_message(
    request_id: &str,
    mode: &str,
    geometry: crate::traits::Geometry,
) -> serde_json::Value {
    serde_json::json!({
        "type":"window.resized",
        "payload":{
            "requestId":request_id,
            "mode":mode,
            "width":geometry.width,
            "height":geometry.height
        }
    })
}

fn window_resize_failed_message(request_id: &str, code: &str) -> serde_json::Value {
    serde_json::json!({
        "type":"window.resize.failed",
        "payload":{"requestId":request_id,"code":code}
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ExpectedWindowGeometry {
    Matched,
    Expired,
    Unrelated,
}

fn classify_expected_window_geometry(
    expected: Option<(crate::traits::Geometry, Instant)>,
    geometry: crate::traits::Geometry,
    capture_matches: bool,
    now: Instant,
) -> ExpectedWindowGeometry {
    match expected {
        Some((expected, expires_at))
            if capture_matches && expected == geometry && expires_at >= now =>
        {
            ExpectedWindowGeometry::Matched
        }
        Some((_, expires_at)) if expires_at < now => ExpectedWindowGeometry::Expired,
        _ => ExpectedWindowGeometry::Unrelated,
    }
}

fn window_resize_busy(
    inflight: bool,
    expected: Option<(crate::traits::Geometry, Instant)>,
    now: Instant,
) -> bool {
    inflight || expected.is_some_and(|(_, expires_at)| expires_at >= now)
}

fn changed_clipboard_text(previous: &str, current: &str) -> Option<String> {
    (previous != current).then(|| current.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn geometry(width: u32, height: u32) -> crate::traits::Geometry {
        crate::traits::Geometry {
            x: 10,
            y: 20,
            width,
            height,
            scale: 1.0,
        }
    }

    fn resize_capability() -> controlled_instance_protocol::RemoteDesktopWindowResize {
        controlled_instance_protocol::RemoteDesktopWindowResize {
            available: true,
            presets: vec![
                controlled_instance_protocol::RemoteDesktopWindowSize {
                    width: 1280,
                    height: 720,
                },
                controlled_instance_protocol::RemoteDesktopWindowSize {
                    width: 1920,
                    height: 1080,
                },
            ],
            fit_to_viewport: true,
        }
    }

    #[test]
    fn window_resize_requires_the_controller_window_target_and_declared_option() {
        let capability = resize_capability();
        assert!(window_resize_target_supported(
            &capability,
            true,
            &crate::traits::WindowResizeTarget::Preset {
                width: 1280,
                height: 720,
            },
        ));
        assert!(window_resize_target_supported(
            &capability,
            true,
            &crate::traits::WindowResizeTarget::Viewport {
                width: 1440,
                height: 900,
            },
        ));
        assert!(!window_resize_target_supported(
            &capability,
            false,
            &crate::traits::WindowResizeTarget::Viewport {
                width: 1440,
                height: 900,
            },
        ));
        assert!(!window_resize_target_supported(
            &capability,
            true,
            &crate::traits::WindowResizeTarget::Preset {
                width: 1366,
                height: 768,
            },
        ));
        assert!(!window_resize_target_supported(
            &controlled_instance_protocol::RemoteDesktopWindowResize::default(),
            true,
            &crate::traits::WindowResizeTarget::Viewport {
                width: 1440,
                height: 900,
            },
        ));
    }

    #[test]
    fn window_resize_busy_covers_inflight_and_fresh_expected_geometry() {
        let now = Instant::now();
        assert!(window_resize_busy(true, None, now));
        assert!(window_resize_busy(
            false,
            Some((geometry(1280, 720), now + Duration::from_secs(1))),
            now,
        ));
        assert!(!window_resize_busy(
            false,
            Some((geometry(1280, 720), now - Duration::from_secs(1))),
            now,
        ));
        assert!(!window_resize_busy(false, None, now));
    }

    #[test]
    fn clipboard_poll_only_emits_changed_native_text() {
        assert_eq!(changed_clipboard_text("same", "same"), None);
        assert_eq!(
            changed_clipboard_text("old", "new"),
            Some("new".to_string())
        );
        assert_eq!(changed_clipboard_text("old", ""), Some(String::new()));
    }

    #[test]
    fn expected_window_geometry_only_absorbs_matching_capture_geometry_once() {
        let now = Instant::now();
        let resized = geometry(1920, 1080);
        let expected = Some((resized, now + Duration::from_secs(2)));
        assert_eq!(
            classify_expected_window_geometry(expected, resized, true, now),
            ExpectedWindowGeometry::Matched,
        );
        assert_eq!(
            classify_expected_window_geometry(expected, resized, false, now),
            ExpectedWindowGeometry::Unrelated,
        );
        assert_eq!(
            classify_expected_window_geometry(expected, geometry(1600, 900), true, now),
            ExpectedWindowGeometry::Unrelated,
        );
        assert_eq!(
            classify_expected_window_geometry(
                Some((resized, now - Duration::from_secs(1))),
                resized,
                true,
                now,
            ),
            ExpectedWindowGeometry::Expired,
        );
    }

    #[test]
    fn window_resize_messages_report_actual_geometry_or_structured_failure() {
        let resized = window_resized_message("request-1", "preset", geometry(1900, 1060));
        assert_eq!(resized["type"], "window.resized");
        assert_eq!(resized["payload"]["requestId"], "request-1");
        assert_eq!(resized["payload"]["mode"], "preset");
        assert_eq!(resized["payload"]["width"], 1900);
        assert_eq!(resized["payload"]["height"], 1060);

        let failed = window_resize_failed_message(
            "request-2",
            &crate::error::BackendError::WindowResizeDenied.to_string(),
        );
        assert_eq!(failed["type"], "window.resize.failed");
        assert_eq!(failed["payload"]["requestId"], "request-2");
        assert_eq!(
            failed["payload"]["code"],
            "REMOTE_DESKTOP_WINDOW_RESIZE_DENIED"
        );
    }

    #[test]
    fn window_resize_failure_codes_preserve_permission_and_support_boundaries() {
        assert_eq!(
            window_resize_failure_code(crate::error::BackendError::WindowResizeDenied),
            "REMOTE_DESKTOP_WINDOW_RESIZE_DENIED"
        );
        assert_eq!(
            window_resize_failure_code(crate::error::BackendError::WindowResizeUnsupported),
            "REMOTE_DESKTOP_WINDOW_RESIZE_UNSUPPORTED"
        );
        assert_eq!(
            window_resize_failure_code(crate::error::BackendError::GeometryChanged),
            "REMOTE_DESKTOP_WINDOW_RESIZE_FAILED"
        );
    }

    #[test]
    fn geometry_suspension_notice_carries_authoritative_revision() {
        let notice = geometry_input_suspended_notice(17);
        assert_eq!(notice["type"], "input.suspended");
        assert_eq!(
            notice["payload"]["cause"],
            "REMOTE_DESKTOP_GEOMETRY_CHANGED"
        );
        assert_eq!(notice["payload"]["recoverable"], true);
        assert_eq!(notice["payload"]["sessionRevision"], 17);
    }

    #[test]
    fn capture_suspension_notice_carries_cause_and_recovery_without_prose() {
        let notice = capture_suspended_notice(crate::error::BackendError::DesktopUnavailable);
        assert_eq!(notice["cause"], "REMOTE_DESKTOP_DESKTOP_UNAVAILABLE");
        assert_eq!(notice["recoverable"], true);
        // User-facing text is localized by the viewer. Keeping it out of the
        // native event prevents a Chinese message from leaking into en-US UI.
        assert!(notice.get("message").is_none());
    }

    #[test]
    fn expired_input_lease_is_recoverable_with_authoritative_revision() {
        let notice = input_suspended_notice(crate::error::BackendError::InputLeaseExpired, 23);
        assert_eq!(notice["type"], "input.suspended");
        assert_eq!(
            notice["payload"]["cause"],
            "REMOTE_DESKTOP_INPUT_LEASE_EXPIRED"
        );
        assert_eq!(notice["payload"]["recoverable"], true);
        assert_eq!(notice["payload"]["sessionRevision"], 23);
    }

    #[test]
    fn stale_input_suspension_is_recoverable() {
        let notice = input_suspended_notice_for_cause("REMOTE_DESKTOP_STALE_EPOCH", 23);
        assert_eq!(notice["type"], "input.suspended");
        assert_eq!(notice["payload"]["cause"], "REMOTE_DESKTOP_STALE_EPOCH");
        assert_eq!(notice["payload"]["recoverable"], true);
        assert_eq!(notice["payload"]["sessionRevision"], 23);
    }

    #[test]
    fn delayed_control_suspension_is_recoverable() {
        let notice = input_suspended_notice_for_cause("REMOTE_DESKTOP_INPUT_QUEUE_DELAYED", 24);
        assert_eq!(notice["type"], "input.suspended");
        assert_eq!(
            notice["payload"]["cause"],
            "REMOTE_DESKTOP_INPUT_QUEUE_DELAYED"
        );
        assert_eq!(notice["payload"]["recoverable"], true);
        assert_eq!(notice["payload"]["sessionRevision"], 24);
    }

    #[test]
    fn guard_failure_suspension_is_recoverable_with_authoritative_revision() {
        let notice = input_suspended_notice(crate::error::BackendError::InputGuardFailed, 21);
        assert_eq!(notice["type"], "input.suspended");
        assert_eq!(
            notice["payload"]["cause"],
            "REMOTE_DESKTOP_INPUT_GUARD_FAILED"
        );
        assert_eq!(notice["payload"]["recoverable"], true);
        assert_eq!(notice["payload"]["sessionRevision"], 21);
    }

    #[tokio::test]
    async fn geometry_suspension_notifies_client_when_input_lease_is_held() {
        let (events, _events_rx) = mpsc::channel(16);
        let mut service = Service {
            registry: Registry::new(),
            live: HashMap::new(),
            input_guard: None,
            input_guard_backend: None,
            mode: crate::capture::Mode::Synthetic,
            show_cursor: true,
            source_salt: crate::session::secret(),
            window_resize: controlled_instance_protocol::RemoteDesktopWindowResize::default(),
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            catalog: None,
            display_catalog: None,
            pending_source: HashMap::new(),
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            selected_source: HashMap::new(),
            #[cfg(target_os = "linux")]
            surface: None,
            events: events.clone(),
            fallbacks: HashMap::new(),
        };
        let owner = Owner {
            actor_id: "fixture".into(),
            device_session_id: "device".into(),
        };
        let target = crate::session::CaptureSelection {
            source_ref: "display".into(),
            stream_region: None,
            control_region: None,
        };
        let now = Instant::now();
        let (snapshot, token) = service
            .registry
            .reserve("geometry", owner.clone(), target.clone(), now)
            .unwrap();
        let viewer = snapshot.viewer_session_id;
        service
            .registry
            .attach(&viewer, &owner, &target, &token, now)
            .unwrap();
        let peer = MediaPeer::new(viewer.clone(), events).await.unwrap();
        let control = peer.control();
        service.live.insert(
            viewer.clone(),
            LivePeer {
                id: viewer.clone(),
                owner: owner.clone(),
                input_backend: None,
                pointer_mapping: None,
                peer,
                control,
                channels: HashMap::new(),
                decoder: Decoder::default(),
                reply_seq: 0,
                clipboard_enabled: false,
                clipboard: String::new(),
                clipboard_baseline_ready: false,
                native_clipboard: None,
                ice_expires_at: None,
                pending_ice_expires_at: None,
                ice_restart_pending: false,
                fallback_generation: None,
                fallback_active: false,
                fallback_control: None,
                webrtc_connected: false,
                input_suspension_notice_at: None,

                capture_suspension: None,
                geometry_input_rearm_pending: false,
                window_resize_inflight: false,
                expected_window_geometry: None,
            },
        );
        service.registry.fallback_activated(&viewer).unwrap();
        service.registry.resume_input(&viewer, now).unwrap();
        let (control_tx, mut control_rx) = mpsc::channel(4);
        service.live.get_mut(&viewer).unwrap().fallback_control = Some(control_tx);

        assert!(service
            .suspend_input_for_geometry(&viewer, &owner)
            .await
            .unwrap());
        assert!(service
            .registry
            .snapshot(&viewer, &owner)
            .unwrap()
            .input_epoch
            .is_none());
        let expected_revision = service
            .registry
            .snapshot(&viewer, &owner)
            .unwrap()
            .session_revision;
        service
            .notify_geometry_input_suspended(&viewer, &owner)
            .await
            .unwrap();
        let message: serde_json::Value =
            serde_json::from_str(&control_rx.try_recv().unwrap()).unwrap();
        assert_eq!(message["type"], "input.suspended");
        assert_eq!(
            message["payload"]["cause"],
            crate::error::BackendError::GeometryChanged.to_string()
        );
        assert_eq!(message["payload"]["recoverable"], true);
        assert_eq!(message["payload"]["sessionRevision"], expected_revision);

        assert!(!service
            .suspend_input_for_geometry(&viewer, &owner)
            .await
            .unwrap());
        assert!(control_rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn geometry_unstable_keeps_input_rearm_intent_until_geometry_settles() {
        let (events, _events_rx) = mpsc::channel(16);
        let mut service = Service {
            registry: Registry::new(),
            live: HashMap::new(),
            input_guard: None,
            input_guard_backend: None,
            mode: crate::capture::Mode::Synthetic,
            show_cursor: true,
            source_salt: crate::session::secret(),
            window_resize: controlled_instance_protocol::RemoteDesktopWindowResize::default(),
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            catalog: None,
            display_catalog: None,
            pending_source: HashMap::new(),
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            selected_source: HashMap::new(),
            #[cfg(target_os = "linux")]
            surface: None,
            events: events.clone(),
            fallbacks: HashMap::new(),
        };
        let owner = Owner {
            actor_id: "fixture".into(),
            device_session_id: "device".into(),
        };
        let target = crate::session::CaptureSelection {
            source_ref: "window".into(),
            stream_region: None,
            control_region: None,
        };
        let now = Instant::now();
        let (snapshot, token) = service
            .registry
            .reserve("geometry-unstable", owner.clone(), target.clone(), now)
            .unwrap();
        let viewer = snapshot.viewer_session_id;
        service
            .registry
            .attach(&viewer, &owner, &target, &token, now)
            .unwrap();
        let peer = MediaPeer::new(viewer.clone(), events).await.unwrap();
        let control = peer.control();
        service.live.insert(
            viewer.clone(),
            LivePeer {
                id: viewer.clone(),
                owner: owner.clone(),
                input_backend: None,
                pointer_mapping: None,
                peer,
                control,
                channels: HashMap::new(),
                decoder: Decoder::default(),
                reply_seq: 0,
                clipboard_enabled: false,
                clipboard: String::new(),
                clipboard_baseline_ready: false,
                native_clipboard: None,
                ice_expires_at: None,
                pending_ice_expires_at: None,
                ice_restart_pending: false,
                fallback_generation: None,
                fallback_active: false,
                fallback_control: None,
                webrtc_connected: false,
                input_suspension_notice_at: None,

                capture_suspension: None,
                geometry_input_rearm_pending: false,
                window_resize_inflight: false,
                expected_window_geometry: None,
            },
        );
        service.registry.fallback_activated(&viewer).unwrap();
        service.registry.resume_input(&viewer, now).unwrap();
        let (control_tx, mut control_rx) = mpsc::channel(4);
        service.live.get_mut(&viewer).unwrap().fallback_control = Some(control_tx);

        let (acknowledged, wait) = tokio::sync::oneshot::channel();
        service
            .event(PeerEvent::GeometryUnstable {
                session: viewer.clone(),
                acknowledged,
            })
            .await
            .unwrap();
        wait.await.unwrap();

        let pending = service
            .live
            .get(&viewer)
            .unwrap()
            .geometry_input_rearm_pending;
        assert!(pending, "unstable geometry must retain the re-arm intent");
        assert!(should_rearm_input_after_geometry(false, pending, true));
        assert!(!should_rearm_input_after_geometry(false, pending, false));
        let message: serde_json::Value =
            serde_json::from_str(&control_rx.try_recv().unwrap()).unwrap();
        assert_eq!(message["type"], "input.suspended");

        service
            .message(viewer.clone(), Message::Control(Control::Suspend), None)
            .await
            .unwrap();
        assert!(
            !service
                .live
                .get(&viewer)
                .unwrap()
                .geometry_input_rearm_pending
        );
    }

    #[tokio::test]
    async fn stale_input_alive_notifies_controller_with_a_recoverable_suspension() {
        let (events, _events_rx) = mpsc::channel(16);
        let mut service = Service {
            registry: Registry::new(),
            live: HashMap::new(),
            input_guard: None,
            input_guard_backend: None,
            mode: crate::capture::Mode::Synthetic,
            show_cursor: true,
            source_salt: crate::session::secret(),
            window_resize: controlled_instance_protocol::RemoteDesktopWindowResize::default(),
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            catalog: None,
            display_catalog: None,
            pending_source: HashMap::new(),
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            selected_source: HashMap::new(),
            #[cfg(target_os = "linux")]
            surface: None,
            events: events.clone(),
            fallbacks: HashMap::new(),
        };
        let owner = Owner {
            actor_id: "fixture".into(),
            device_session_id: "device".into(),
        };
        let target = crate::session::CaptureSelection {
            source_ref: "display".into(),
            stream_region: None,
            control_region: None,
        };
        let now = Instant::now();
        let (snapshot, token) = service
            .registry
            .reserve("stale-alive", owner.clone(), target.clone(), now)
            .unwrap();
        let viewer = snapshot.viewer_session_id;
        service
            .registry
            .attach(&viewer, &owner, &target, &token, now)
            .unwrap();
        let peer = MediaPeer::new(viewer.clone(), events).await.unwrap();
        let control = peer.control();
        service.live.insert(
            viewer.clone(),
            LivePeer {
                id: viewer.clone(),
                owner: owner.clone(),
                input_backend: None,
                pointer_mapping: None,
                peer,
                control,
                channels: HashMap::new(),
                decoder: Decoder::default(),
                reply_seq: 0,
                clipboard_enabled: false,
                clipboard: String::new(),
                clipboard_baseline_ready: false,
                native_clipboard: None,
                ice_expires_at: None,
                pending_ice_expires_at: None,
                ice_restart_pending: false,
                fallback_generation: None,
                fallback_active: false,
                fallback_control: None,
                webrtc_connected: false,
                input_suspension_notice_at: None,

                capture_suspension: None,
                geometry_input_rearm_pending: false,
                window_resize_inflight: false,
                expected_window_geometry: None,
            },
        );
        service.registry.fallback_activated(&viewer).unwrap();
        let expired_at = now - crate::session::INPUT_LIVENESS - Duration::from_millis(1);
        let epoch = service.registry.resume_input(&viewer, expired_at).unwrap();
        let (control_tx, mut control_rx) = mpsc::channel(4);
        service.live.get_mut(&viewer).unwrap().fallback_control = Some(control_tx);

        service
            .message(
                viewer.clone(),
                Message::Control(Control::Alive(crate::channel::Epoch { input_epoch: epoch })),
                None,
            )
            .await
            .unwrap();

        let expected_revision = service
            .registry
            .snapshot(&viewer, &owner)
            .unwrap()
            .session_revision;
        let message: serde_json::Value =
            serde_json::from_str(&control_rx.try_recv().unwrap()).unwrap();
        assert_eq!(message["type"], "input.suspended");
        assert_eq!(
            message["payload"]["cause"],
            "REMOTE_DESKTOP_INPUT_LEASE_EXPIRED"
        );
        assert_eq!(message["payload"]["recoverable"], true);
        assert_eq!(message["payload"]["sessionRevision"], expected_revision);
        assert!(service
            .registry
            .snapshot(&viewer, &owner)
            .unwrap()
            .input_epoch
            .is_none());
    }

    #[tokio::test]
    async fn window_enumeration_cannot_stall_an_occupied_authority_actor() {
        let (events, _receiver) = mpsc::channel(1);
        let mut service = Service {
            registry: Registry::new(),
            live: HashMap::new(),
            input_guard: None,
            input_guard_backend: None,
            mode: crate::capture::Mode::Control,
            show_cursor: true,
            source_salt: crate::session::secret(),
            window_resize: controlled_instance_protocol::RemoteDesktopWindowResize::default(),
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            catalog: None,
            display_catalog: None,
            pending_source: HashMap::new(),
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            selected_source: HashMap::new(),
            #[cfg(target_os = "linux")]
            surface: None,
            events,
            fallbacks: HashMap::new(),
        };
        let owner = Owner {
            actor_id: "fixture".into(),
            device_session_id: "device".into(),
        };
        service
            .registry
            .reserve(
                "owned",
                owner.clone(),
                crate::session::CaptureSelection {
                    source_ref: "display".into(),
                    stream_region: None,
                    control_region: None,
                },
                Instant::now(),
            )
            .unwrap();
        let reply = service
            .execute(&Request {
                request_id: "enumerate".into(),
                boot_id: service.registry.boot_id().into(),
                command: Command::ListSources { owner },
            })
            .await
            .unwrap();
        assert!(matches!(
            reply,
            Reply::Error { code }
                if code == crate::error::BackendError::WindowUnsupported.to_string()
        ));
    }
    #[tokio::test]
    async fn failed_construction_records_backend_cause_and_frees_slot_without_a_live_peer() {
        let (events, _receiver) = mpsc::channel(1);
        let mut service = Service {
            registry: Registry::new(),
            live: HashMap::new(),
            input_guard: None,
            input_guard_backend: None,
            mode: crate::capture::Mode::Control,
            show_cursor: true,
            source_salt: crate::session::secret(),
            window_resize: controlled_instance_protocol::RemoteDesktopWindowResize::default(),
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            catalog: None,
            display_catalog: None,
            pending_source: HashMap::new(),
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            selected_source: HashMap::new(),
            #[cfg(target_os = "linux")]
            surface: None,
            events,
            fallbacks: HashMap::new(),
        };
        let owner = Owner {
            actor_id: "fixture".into(),
            device_session_id: "device".into(),
        };
        let now = Instant::now();
        let (snapshot, token) = service
            .registry
            .reserve(
                "first",
                owner.clone(),
                crate::session::CaptureSelection {
                    source_ref: "display".into(),
                    stream_region: None,
                    control_region: None,
                },
                now,
            )
            .unwrap();
        service
            .registry
            .attach(
                &snapshot.viewer_session_id,
                &owner,
                &crate::session::CaptureSelection {
                    source_ref: "display".into(),
                    stream_region: None,
                    control_region: None,
                },
                &token,
                now,
            )
            .unwrap();
        service
            .fail_backend(
                &snapshot.viewer_session_id,
                crate::error::BackendError::InputPermissionRequired,
            )
            .await;
        let failed = service
            .registry
            .snapshot(&snapshot.viewer_session_id, &owner)
            .unwrap();
        assert_eq!(failed.phase, Phase::Failed);
        assert_eq!(
            failed.reason.as_deref(),
            Some("REMOTE_DESKTOP_INPUT_PERMISSION_REQUIRED")
        );
        assert!(service
            .registry
            .reserve(
                "replacement",
                owner,
                crate::session::CaptureSelection {
                    source_ref: "display".into(),
                    stream_region: None,
                    control_region: None
                },
                Instant::now()
            )
            .is_ok());
    }

    async fn synthetic_fallback_peer() -> (
        Service,
        String,
        Owner,
        crate::session::CaptureSelection,
        mpsc::Receiver<PeerEvent>,
    ) {
        let (events, _receiver) = mpsc::channel(16);
        let mut service = Service {
            registry: Registry::new(),
            live: HashMap::new(),
            input_guard: None,
            input_guard_backend: None,
            mode: crate::capture::Mode::Synthetic,
            show_cursor: true,
            source_salt: crate::session::secret(),
            window_resize: controlled_instance_protocol::RemoteDesktopWindowResize::default(),
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            catalog: None,
            display_catalog: None,
            pending_source: HashMap::new(),
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            selected_source: HashMap::new(),
            #[cfg(target_os = "linux")]
            surface: None,
            events: events.clone(),
            fallbacks: HashMap::new(),
        };
        let owner = Owner {
            actor_id: "fixture".into(),
            device_session_id: "device".into(),
        };
        let target = crate::session::CaptureSelection {
            source_ref: "display".into(),
            stream_region: None,
            control_region: None,
        };
        let now = Instant::now();
        let (snapshot, token) = service
            .registry
            .reserve("fallback", owner.clone(), target.clone(), now)
            .unwrap();
        let viewer = snapshot.viewer_session_id;
        service
            .registry
            .attach(&viewer, &owner, &target, &token, now)
            .unwrap();
        let peer = MediaPeer::new(viewer.clone(), events).await.unwrap();
        let control = peer.control();
        service.live.insert(
            viewer.clone(),
            LivePeer {
                id: viewer.clone(),
                owner: owner.clone(),
                input_backend: None,
                pointer_mapping: None,
                peer,
                control: control.clone(),
                channels: HashMap::new(),
                decoder: Decoder::default(),
                reply_seq: 0,
                clipboard_enabled: false,
                clipboard: String::new(),
                clipboard_baseline_ready: false,
                native_clipboard: None,
                ice_expires_at: None,
                pending_ice_expires_at: None,
                ice_restart_pending: false,
                fallback_generation: None,
                fallback_active: false,
                fallback_control: None,
                webrtc_connected: false,
                input_suspension_notice_at: None,

                capture_suspension: None,
                geometry_input_rearm_pending: false,
                window_resize_inflight: false,
                expected_window_geometry: None,
            },
        );

        (service, viewer, owner, target, _receiver)
    }

    #[tokio::test]
    async fn synthetic_clipboard_correlates_writes_and_reads_without_a_native_worker() {
        let (mut service, viewer, _, _, _receiver) = synthetic_fallback_peer().await;
        let (sender, mut replies) = mpsc::channel(4);
        let peer = service.live.get_mut(&viewer).unwrap();
        peer.fallback_control = Some(sender);
        peer.clipboard_enabled = true;
        peer.seed_clipboard_baseline().await;
        for (seq, kind, payload, expected) in [
            (
                11,
                "clipboard.write",
                serde_json::json!({"text":"private-test-value"}),
                "clipboard.written",
            ),
            (
                12,
                "clipboard.read",
                serde_json::json!({}),
                "clipboard.text",
            ),
        ] {
            let bytes = serde_json::to_vec(&serde_json::json!({"v":CHANNEL_VERSION, "seq":seq, "type":kind, "payload":payload})).unwrap();
            let peer = service.live.get_mut(&viewer).unwrap();
            let (message, _) = peer.decoder.decode(Channel::Clipboard, &bytes).unwrap();
            service
                .message(viewer.clone(), message, None)
                .await
                .unwrap();
            let reply: serde_json::Value =
                serde_json::from_str(&replies.try_recv().unwrap()).unwrap();
            assert_eq!(reply["type"], expected);
            assert_eq!(reply["seq"], seq - 10);
            if kind == "clipboard.read" {
                assert_eq!(reply["payload"]["text"], "private-test-value");
            }
        }
        assert!(service.live[&viewer].native_clipboard.is_none());
    }

    #[tokio::test]
    async fn fallback_activates_capture_without_webrtc_connected_and_survives_pair_reconnect() {
        let (mut service, viewer, owner, target, _receiver) = synthetic_fallback_peer().await;
        let control = service.live[&viewer].control.clone();
        let (media, mut media_rx) = mpsc::channel(4);
        let (control_ws, mut control_rx) = mpsc::channel(8);
        let (reply, reply_rx) = tokio::sync::oneshot::channel();
        service
            .fallback_event(FallbackEvent::Attach {
                role: Role::Media,
                generation: "fgen_pair".into(),
                viewer: viewer.clone(),
                owner: owner.clone(),
                capture_selection: target.clone(),
                media: Some(media),
                control: None,
                reply,
            })
            .await
            .unwrap();
        assert!(reply_rx.await.unwrap().is_ok());
        let (reply, reply_rx) = tokio::sync::oneshot::channel();
        service
            .fallback_event(FallbackEvent::Attach {
                role: Role::Control,
                generation: "fgen_pair".into(),
                viewer: viewer.clone(),
                owner: owner.clone(),
                capture_selection: target.clone(),
                media: None,
                control: Some(control_ws),
                reply,
            })
            .await
            .unwrap();
        assert!(reply_rx.await.unwrap().is_ok());

        let frame = tokio::time::timeout(Duration::from_secs(10), media_rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(frame.keyframe);
        assert!(!frame.data.is_empty());
        service
            .fallback_event(FallbackEvent::MediaStarted {
                generation: "fgen_pair".into(),
            })
            .await
            .unwrap();
        let ready = tokio::time::timeout(Duration::from_secs(1), control_rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(ready.contains("fallback.ready"));
        let active = service.registry.snapshot(&viewer, &owner).unwrap();
        assert_eq!(active.phase, Phase::Active);
        assert_eq!(active.transport, "websocket-fallback");
        assert!(!active.media_paused);

        service
            .fallback_event(FallbackEvent::Detach {
                role: Role::Media,
                generation: "fgen_pair".into(),
            })
            .await
            .unwrap();
        assert!(control.paused.load(Ordering::SeqCst));
        assert_eq!(
            service
                .registry
                .snapshot(&viewer, &owner)
                .unwrap()
                .transport,
            "websocket-fallback"
        );

        let (media, mut media_rx) = mpsc::channel(4);
        let (control_ws, mut control_rx) = mpsc::channel(8);
        for (role, media, control) in [
            (Role::Media, Some(media), None),
            (Role::Control, None, Some(control_ws)),
        ] {
            let (reply, reply_rx) = tokio::sync::oneshot::channel();
            service
                .fallback_event(FallbackEvent::Attach {
                    role,
                    generation: "fgen_2".into(),
                    viewer: viewer.clone(),
                    owner: owner.clone(),
                    capture_selection: target.clone(),
                    media,
                    control,
                    reply,
                })
                .await
                .unwrap();
            assert!(reply_rx.await.unwrap().is_ok());
        }
        assert!(!control.paused.load(Ordering::SeqCst));
        let frame = tokio::time::timeout(Duration::from_secs(10), media_rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(!frame.data.is_empty());
        service
            .fallback_event(FallbackEvent::MediaStarted {
                generation: "fgen_2".into(),
            })
            .await
            .unwrap();
        assert!(
            tokio::time::timeout(Duration::from_secs(1), control_rx.recv())
                .await
                .unwrap()
                .unwrap()
                .contains("fallback.ready")
        );

        service
            .effects(
                &viewer,
                Effects {
                    close_peer: true,
                    ..Effects::default()
                },
            )
            .await;
        assert!(service.fallbacks.is_empty());
    }
}

//! Explicit native capture diagnostic: report dimensions/counters only. Never
//! save captured pixels, native IDs, titles, or screen contents to an artifact.
#[cfg(target_os = "macos")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use desktop_streaming::{
        codec::Limits,
        platform::macos::{Capture, WindowCatalog},
        session::Owner,
        synthetic::SoftwareEncoder,
        traits::CapturePrecision,
        video::{Budget, Frame},
    };
    use openh264::formats::YUVSource;
    use std::time::{Duration, Instant};
    let mut owned_window = false;
    let mut precision = CapturePrecision::Auto;
    for argument in std::env::args().skip(1) {
        match argument.as_str() {
            "--owned-window" => owned_window = true,
            "--performance" => precision = CapturePrecision::Performance,
            _ => anyhow::bail!("expected --owned-window and/or --performance"),
        }
    }
    let mut replay_rejected = false;
    let mut capture = if owned_window {
        let mut catalog = WindowCatalog::default();
        let owner = Owner {
            actor_id: "native-probe".into(),
            device_session_id: "owned-fixture".into(),
        };
        // Test-only selection of the fixture we own. Native app titles/handles
        // never enter results; this is not a product window-selection policy.
        let entries = catalog.enumerate(owner.clone()).await?;
        let selected = entries
            .iter()
            .find(|entry| entry.title == "G1 owned macOS input fixture" && entry.capturable)
            .ok_or_else(|| anyhow::anyhow!("owned fixture window missing"))?;
        let capture = catalog.consume(&selected.source_ref, &owner).await?;
        replay_rejected = catalog.consume(&selected.source_ref, &owner).await.is_err();
        capture
    } else {
        Capture::primary_display().await?
    };
    capture.set_capture_precision(precision)?;
    let geometry = capture.geometry();
    let capture_size = capture.capture_dimensions();
    let mut phases = Vec::new();
    for phase in 0..2 {
        let began = Instant::now();
        let mut frames = 0;
        let mut encoded = None;
        let mut pixel_size = None;
        let limits = Limits::default();
        let mut encoder = SoftwareEncoder::with_limits(2_000_000, limits)?;
        while began.elapsed() < Duration::from_secs(5) && frames < 10 {
            if let Some(frame) = capture.frame(true)? {
                let Frame::Native420(native) = &frame else {
                    anyhow::bail!("native capture returned a non-native frame");
                };
                anyhow::ensure!(
                    native.captured_at >= began,
                    "obsolete native sample after resume"
                );
                pixel_size = Some((native.geometry.width, native.geometry.height));
                if encoded.is_none() {
                    let budget = Budget::select_with_limits(
                        native.geometry.width,
                        native.geometry.height,
                        2_000_000,
                        limits,
                    );
                    let yuv = frame.into_i420(budget)?;
                    if let Some(frame) = encoder.encode(&yuv, true)? {
                        let mut decoder = openh264::decoder::Decoder::new()?;
                        let decoded = decoder.decode(&frame.annex_b)?.ok_or_else(|| {
                            anyhow::anyhow!("native IDR not independently decodable")
                        })?;
                        anyhow::ensure!(
                            decoded.dimensions() == (budget.width as usize, budget.height as usize),
                            "decoded geometry mismatch"
                        );
                        encoded = Some(
                            serde_json::json!({"width":budget.width,"height":budget.height,"idr":frame.keyframe,"bytes":frame.annex_b.len()}),
                        );
                    }
                }
                frames += 1;
            }
            tokio::time::sleep(Duration::from_millis(33)).await;
        }
        anyhow::ensure!(frames == 10 && encoded.is_some(), "native frames missing");
        capture.pause()?;
        phases.push(serde_json::json!({"phase":phase,"frames":frames,"freshAfterResume":true,"pixelSize":pixel_size,"encoded":encoded,"elapsedMs":began.elapsed().as_millis()}));
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    println!(
        "{}",
        serde_json::json!({"ok":true,"target":if owned_window{"owned-window"}else{"display"},"precision":precision,"captureSize":[capture_size.0,capture_size.1],"actuatorSize":[geometry.width,geometry.height],"replayRejected":replay_rejected,"phases":phases})
    );
    Ok(())
}
/// Measure the same Windows stages as the live pipeline without sending or
/// persisting pixels. Serial time and the slowest stage distinguish pipeline
/// throughput from the cost of an individual capture/convert/encode operation.
#[cfg(target_os = "windows")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use desktop_streaming::{
        codec::Limits,
        platform::{apple_windows::Capture, windows_access},
        synthetic::SoftwareEncoder,
        video::{BgraConverter, Budget},
    };
    use std::time::{Duration, Instant};

    let arguments = std::env::args().skip(1).collect::<Vec<_>>();
    if arguments.iter().any(|arg| arg == "--codecs") {
        use desktop_streaming::{
            codec::{local_video_codecs, VideoCodec},
            platform::windows_encoder,
        };
        let h264 = windows_encoder::probe_codec(VideoCodec::H264);
        let h265 = windows_encoder::probe_codec(VideoCodec::H265);
        println!(
            "{}",
            serde_json::json!({
                "advertised": local_video_codecs().iter().map(|codec| codec.as_str()).collect::<Vec<_>>(),
                "h264": h264.as_ref().map(|_| ()).map_err(|error| error.to_string()),
                "h265": h265.as_ref().map(|_| ()).map_err(|error| error.to_string()),
            })
        );
        return Ok(());
    }
    if arguments.iter().any(|arg| arg == "--hardware") {
        return windows_hardware_probe().await;
    }

    let mut capture = Capture::primary_display_with_cursor(false).await?;
    let size = capture.capture_dimensions();
    let limits = Limits::parse("packetization-mode=1;profile-level-id=42e02a")?;
    let mut converter = BgraConverter::new();
    let mut samples = Vec::new();
    for resolution in [None, Some((1280, 720))] {
        let budget = Budget::select_with_limits_resolution_and_fps(
            size.0,
            size.1,
            8_000_000,
            limits,
            resolution,
            Some(60),
        );
        let mut encoder =
            SoftwareEncoder::with_quality_at_frame_rate(8_000_000, limits, 0, budget.fps)?;
        let began = Instant::now();
        let mut stages = Vec::new();
        let mut emitted = 0;
        let mut fresh = 0;
        let mut previous_capture = None;
        while stages.len() < 60 && began.elapsed() < Duration::from_secs(20) {
            let start = Instant::now();
            windows_access::check()?;
            let access_us = start.elapsed().as_micros();
            let start = Instant::now();
            let Some(raw) = capture.frame(true)? else {
                tokio::time::sleep(Duration::from_millis(10)).await;
                continue;
            };
            let capture_us = start.elapsed().as_micros();
            if previous_capture != Some(raw.captured_at) {
                fresh += 1;
                previous_capture = Some(raw.captured_at);
            }
            let start = Instant::now();
            let yuv = converter.convert(raw, budget)?;
            let convert_us = start.elapsed().as_micros();
            let start = Instant::now();
            let encoded = encoder.encode(&yuv, stages.is_empty())?;
            let encode_us = start.elapsed().as_micros();
            emitted += usize::from(encoded.is_some());
            stages.push([access_us, capture_us, convert_us, encode_us]);
        }
        anyhow::ensure!(!stages.is_empty(), "native capture returned no frames");
        let means: Vec<_> = (0..4)
            .map(|stage| stages.iter().map(|s| s[stage]).sum::<u128>() as f64 / stages.len() as f64)
            .collect();
        samples.push(serde_json::json!({
            "width":budget.width,"height":budget.height,"targetFps":budget.fps,
            "frames":stages.len(),"emitted":emitted,"freshCaptures":fresh,
            "elapsedMs":began.elapsed().as_millis(),
            "meanMicros":{"access":means[0],"capture":means[1],"convert":means[2],"encode":means[3]},
            "maxMicros":(0..4).map(|stage|stages.iter().map(|s|s[stage]).max().unwrap()).collect::<Vec<_>>()
        }));
    }
    capture.pause()?;
    println!(
        "{}",
        serde_json::json!({"captureSize":[size.0,size.1],"samples":samples})
    );
    Ok(())
}
#[cfg(target_os = "windows")]
async fn windows_hardware_probe() -> anyhow::Result<()> {
    use crabgrab::feature::dx11::WindowsDx11VideoFrame;
    use desktop_streaming::{
        codec::{Limits, VideoCodec},
        encoder::{Encoder, Policy},
        platform::{apple_windows::Capture, windows_encoder},
        video::{Budget, Frame},
    };
    use openh264::formats::YUVSource;
    use std::time::{Duration, Instant};
    let mut capture = Capture::primary_display_with_cursor(false).await?;
    let size = capture.capture_dimensions();
    let limits = Limits::parse("packetization-mode=1;profile-level-id=42e02a")?;
    let capture_deadline = Instant::now() + Duration::from_secs(5);
    let first = loop {
        if let Some(frame) = capture.native_frame()? {
            break frame;
        }
        anyhow::ensure!(Instant::now() < capture_deadline, "native frame timeout");
        tokio::time::sleep(Duration::from_millis(10)).await;
    };
    // Retain the adapter's initialization error in this explicit diagnostic;
    // the product selector logs only a sanitized fallback notice.
    let (texture, _) = first.frame.get_dx11_texture()?;
    let device = unsafe { texture.GetDevice()? };
    let initial_budget = Budget::select_with_limits_resolution_and_fps(
        size.0,
        size.1,
        8_000_000,
        limits,
        None,
        Some(60),
    );
    let started = Instant::now();
    let mut direct = windows_encoder::Encoder::new(
        &device,
        first.geometry,
        initial_budget,
        8_000_000,
        limits,
        VideoCodec::H264,
    )?;
    let startup_ms = started.elapsed().as_millis();
    let encoded = direct.encode(&texture, true)?;
    anyhow::ensure!(encoded.keyframe, "native hardware first IDR missing");
    drop(direct);
    let hevc_limits = Limits {
        level: 123,
        max_fs: 8_704,
        max_mbps: 1_000_000,
        max_bitrate: 24_000_000,
    };
    let hevc_budget = Budget::select_with_limits_resolution_and_fps(
        size.0,
        size.1,
        8_000_000,
        hevc_limits,
        None,
        Some(60),
    );
    let mut hevc = Encoder::new(
        8_000_000,
        hevc_limits,
        0,
        Policy::Automatic,
        VideoCodec::H265,
    )?;
    let hevc_frame = hevc
        .encode(Frame::D3d11(first), hevc_budget, true)?
        .ok_or_else(|| anyhow::anyhow!("HEVC hardware output missing"))?;
    anyhow::ensure!(
        hevc_frame.keyframe && hevc.name() == "mediafoundation" && !hevc.is_software(),
        "HEVC hardware IDR missing"
    );
    use rtc::rtp::{codec::h265::HevcPayloader, packetizer::Payloader};
    let mut hevc_packetizer = HevcPayloader::default();
    let hevc_packets =
        hevc_packetizer.payload(1_200, &bytes::Bytes::from(hevc_frame.annex_b.clone()))?;
    anyhow::ensure!(!hevc_packets.is_empty(), "HEVC output did not packetize");
    let hevc_probe = serde_json::json!({
        "width": hevc_budget.width,
        "height": hevc_budget.height,
        "fps": hevc_budget.fps,
        "bytes": hevc_frame.annex_b.len(),
        "packets": hevc_packets.len(),
        "keyframe": hevc_frame.keyframe,
    });
    let mut encoder = Encoder::new(8_000_000, limits, 0, Policy::Automatic, VideoCodec::H264)?;
    let mut phases = Vec::new();
    for (width, height, fps) in [(1920, 1080, 60), (1280, 720, 30), (1920, 1080, 60)] {
        encoder.reconfigure(8_000_000, limits, 0, VideoCodec::H264)?;
        let budget = Budget::select_with_limits_resolution_and_fps(
            size.0,
            size.1,
            8_000_000,
            limits,
            Some((width, height)),
            Some(fps),
        );
        let mut decoder = openh264::decoder::Decoder::new()?;
        let mut timings = Vec::new();
        let mut keyframes = 0;
        for index in 0..30 {
            if index == 15 {
                encoder.reconfigure(4_000_000, limits, 0, VideoCodec::H264)?;
            }
            let started = Instant::now();
            let frame = capture
                .native_frame()?
                .ok_or_else(|| anyhow::anyhow!("native frame missing"))?;
            let requested_idr = index % 10 == 0;
            let frame = encoder
                .encode(Frame::D3d11(frame), budget, requested_idr)?
                .ok_or_else(|| anyhow::anyhow!("hardware output missing"))?;
            let elapsed = started.elapsed();
            anyhow::ensure!(
                encoder.name() == "mediafoundation" && !encoder.is_software(),
                "native pipeline unexpectedly used CPU fallback"
            );
            anyhow::ensure!(
                !requested_idr || frame.keyframe,
                "requested hardware IDR missing"
            );
            if frame.keyframe {
                keyframes += 1;
                decoder = openh264::decoder::Decoder::new()?;
            }
            let decoded = decoder
                .decode(&frame.annex_b)?
                .ok_or_else(|| anyhow::anyhow!("hardware frame not decodable"))?;
            anyhow::ensure!(
                decoded.dimensions() == (budget.width as usize, budget.height as usize),
                "hardware decoded geometry mismatch"
            );
            timings.push(elapsed.as_micros());
            tokio::time::sleep(budget.frame_time().saturating_sub(elapsed)).await;
        }
        phases.push(serde_json::json!({"width":budget.width,"height":budget.height,"fps":budget.fps,"frames":timings.len(),"keyframes":keyframes,"meanPipelineMicros":timings.iter().sum::<u128>() as f64/timings.len() as f64,"maxPipelineMicros":timings.iter().max()}));
    }
    let budget = Budget {
        width: 640,
        height: 360,
        fps: 30,
    };
    let mut software = Encoder::new(4_000_000, limits, 0, Policy::Software, VideoCodec::H264)?;
    let frame = capture
        .native_frame()?
        .ok_or_else(|| anyhow::anyhow!("fallback native frame missing"))?;
    let encoded = software
        .encode(Frame::D3d11(frame), budget, true)?
        .ok_or_else(|| anyhow::anyhow!("software fallback IDR missing"))?;
    anyhow::ensure!(
        software.name() == "openh264" && encoded.keyframe,
        "software fallback did not start at IDR"
    );
    let mut decoder = openh264::decoder::Decoder::new()?;
    let decoded = decoder
        .decode(&encoded.annex_b)?
        .ok_or_else(|| anyhow::anyhow!("software fallback not decodable"))?;
    anyhow::ensure!(
        decoded.dimensions() == (640, 360),
        "software fallback geometry changed"
    );
    capture.pause()?;
    println!(
        "{}",
        serde_json::json!({"ok":true,"encoder":encoder.name(),"captureSize":[size.0,size.1],"startupMs":startup_ms,"hevc":hevc_probe,"softwareFallback":true,"phases":phases})
    );
    Ok(())
}
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn main() -> anyhow::Result<()> {
    anyhow::bail!("macOS/Windows native diagnostic only")
}

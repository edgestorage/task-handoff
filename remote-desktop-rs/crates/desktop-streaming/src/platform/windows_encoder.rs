//! D3D11 BGRA -> scaled BT.709 NV12 -> hardware-only Media Foundation H.264/H.265.
//! One input is submitted at a time; WGC and DXGI samples retain their textures
//! through output completion. Only the compressed bitstream reaches CPU memory.
use crate::{
    codec::{Limits, VideoCodec},
    traits::{EncodedFrame, Geometry},
    video::Budget,
};
use anyhow::Context;
use std::{
    mem::ManuallyDrop,
    sync::OnceLock,
    time::{Duration, Instant},
};
use windows::{
    core::{ComInterface, Interface, GUID},
    Win32::{
        Foundation::{BOOL, RECT, RPC_E_CHANGED_MODE, VARIANT_BOOL},
        Graphics::{Direct3D::*, Direct3D11::*, Dxgi::Common::*},
        Media::MediaFoundation::*,
        System::{Com::*, Variant::*},
    },
};

const MAX_BITSTREAM: u32 = 16 * 1024 * 1024;
const DEADLINE: Duration = Duration::from_secs(2);
/// Keep periodic IDRs at roughly two seconds at 60 fps. Receiver PLI/FIR,
/// resolution changes and explicit keyframe requests still force an immediate
/// IDR. Leaving this driver-defined produced IDRs every 8-15 frames, which
/// recreated large decode dependencies and burst traffic under moderate load.
const HARDWARE_GOP_FRAMES: u32 = 120;

// Tokio blocking tasks may use different OS threads. Initialize COM at every
// entry, and release only the apartment reference acquired by this entry.
struct Apartment(bool);
impl Apartment {
    fn enter() -> anyhow::Result<Self> {
        match unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) } {
            Ok(()) => Ok(Self(true)),
            Err(error) if error.code() == RPC_E_CHANGED_MODE => Ok(Self(false)),
            Err(error) => Err(error.into()),
        }
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() };
        }
    }
}
fn startup() -> anyhow::Result<()> {
    // MF is a process-wide service, shared by all stream-local encoders.
    static STARTED: OnceLock<Result<(), i32>> = OnceLock::new();
    let result = STARTED.get_or_init(|| unsafe {
        MFStartup(MF_VERSION, MFSTARTUP_FULL).map_err(|error| error.code().0)
    });
    anyhow::ensure!(result.is_ok(), "Media Foundation startup failed");
    Ok(())
}

/// Prove that this machine can initialize the D3D11-aware MFT and emit one
/// syntactically valid IDR. Registration alone can advertise an MFT that a
/// particular adapter or driver cannot configure.
pub fn available(codec: VideoCodec) -> bool {
    static H264: OnceLock<bool> = OnceLock::new();
    static H265: OnceLock<bool> = OnceLock::new();
    match codec {
        VideoCodec::H264 => *H264.get_or_init(|| probe_codec(codec).is_ok()),
        VideoCodec::H265 => *H265.get_or_init(|| probe_codec(codec).is_ok()),
    }
}

pub fn probe_codec(codec: VideoCodec) -> anyhow::Result<()> {
    let _apartment = Apartment::enter()?;
    startup()?;
    let mut device = None;
    unsafe {
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_HARDWARE,
            None,
            D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
            Some(&[D3D_FEATURE_LEVEL_11_0]),
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            None,
        )?;
    }
    let device = device.context("hardware D3D11 device missing")?;
    let bgra = vec![0u8; 320 * 180 * 4];
    let desc = D3D11_TEXTURE2D_DESC {
        Width: 320,
        Height: 180,
        MipLevels: 1,
        ArraySize: 1,
        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        Usage: D3D11_USAGE_DEFAULT,
        BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
        ..Default::default()
    };
    let data = D3D11_SUBRESOURCE_DATA {
        pSysMem: bgra.as_ptr().cast(),
        SysMemPitch: 320 * 4,
        SysMemSlicePitch: 0,
    };
    let mut texture = None;
    unsafe {
        device.CreateTexture2D(&desc, Some(&data), Some(&mut texture))?;
    }
    let geometry = Geometry {
        x: 0,
        y: 0,
        width: 320,
        height: 180,
        scale: 1.0,
    };
    let budget = Budget {
        width: 320,
        height: 180,
        fps: 30,
    };
    let limits = Limits {
        level: match codec {
            VideoCodec::H264 => 40,
            VideoCodec::H265 => 123,
        },
        max_fs: 4_096,
        max_mbps: 1_000_000,
        max_bitrate: 4_000_000,
    };
    let mut encoder = Encoder::new(&device, geometry, budget, 2_000_000, limits, codec)?;
    let frame = encoder.encode(texture.as_ref().context("probe texture missing")?, true)?;
    anyhow::ensure!(
        frame.keyframe,
        "hardware {} probe did not emit an IDR",
        codec.as_str()
    );
    Ok(())
}

fn enumerate(codec: VideoCodec) -> anyhow::Result<Activations> {
    let output = MFT_REGISTER_TYPE_INFO {
        guidMajorType: MFMediaType_Video,
        guidSubtype: output_subtype(codec),
    };
    let input = MFT_REGISTER_TYPE_INFO {
        guidMajorType: MFMediaType_Video,
        guidSubtype: MFVideoFormat_NV12,
    };
    let mut list = Activations {
        ptr: std::ptr::null_mut(),
        count: 0,
    };
    unsafe {
        MFTEnumEx(
            MFT_CATEGORY_VIDEO_ENCODER,
            MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER,
            Some(&input),
            Some(&output),
            &mut list.ptr,
            &mut list.count,
        )?;
    }
    Ok(list)
}

fn output_subtype(codec: VideoCodec) -> GUID {
    match codec {
        VideoCodec::H264 => MFVideoFormat_H264,
        VideoCodec::H265 => MFVideoFormat_HEVC,
    }
}

struct Activations {
    ptr: *mut Option<IMFActivate>,
    count: u32,
}
impl Drop for Activations {
    fn drop(&mut self) {
        if !self.ptr.is_null() {
            unsafe {
                for index in 0..self.count as usize {
                    std::ptr::drop_in_place(self.ptr.add(index));
                }
                CoTaskMemFree(Some(self.ptr.cast()));
            }
        }
    }
}
struct Activation(IMFActivate);
impl Drop for Activation {
    fn drop(&mut self) {
        unsafe {
            let _ = self.0.ShutdownObject();
        }
    }
}

enum Request {
    Encode {
        texture: ID3D11Texture2D,
        capture: Option<std::sync::Arc<crabgrab::prelude::VideoFrame>>,
        idr: bool,
        reply: std::sync::mpsc::SyncSender<anyhow::Result<EncodedFrame>>,
    },
    Bitrate {
        value: u32,
        reply: std::sync::mpsc::SyncSender<anyhow::Result<()>>,
    },
}
/// MF interfaces remain on one COM-initialized worker for their entire
/// lifetime. Only free-threaded D3D11 resources cross the bounded channel.
pub struct Encoder {
    tx: std::sync::mpsc::SyncSender<Request>,
    device: ID3D11Device,
    source: (u32, u32),
    budget: Budget,
}
impl Encoder {
    pub fn new(
        device: &ID3D11Device,
        geometry: Geometry,
        budget: Budget,
        bitrate: u32,
        limits: Limits,
        codec: VideoCodec,
    ) -> anyhow::Result<Self> {
        let (tx, rx) = std::sync::mpsc::sync_channel::<Request>(1);
        let (ready, wait) = std::sync::mpsc::sync_channel(1);
        let native_device = device.clone();
        std::thread::Builder::new()
            .name("desktop-mf-encoder".into())
            .spawn(move || {
                let run = || -> anyhow::Result<Session> {
                    Session::new(&native_device, geometry, budget, bitrate, limits, codec)
                };
                let _apartment = match Apartment::enter() {
                    Ok(apartment) => apartment,
                    Err(error) => {
                        let _ = ready.send(Err(error));
                        return;
                    }
                };
                let mut session = match run() {
                    Ok(session) => session,
                    Err(error) => {
                        let _ = ready.send(Err(error));
                        return;
                    }
                };
                if ready.send(Ok(())).is_err() {
                    return;
                }
                for request in rx {
                    let failed = match request {
                        Request::Encode {
                            texture,
                            capture,
                            idr,
                            reply,
                        } => {
                            let result = session.encode(&texture, idr);
                            // A timed-out caller may already have selected software.
                            // Keep the WGC pool slot leased until GPU work returns.
                            drop(capture);
                            let failed = result.is_err();
                            let _ = reply.send(result);
                            failed
                        }
                        Request::Bitrate { value, reply } => {
                            let result =
                                set_u32(&session.codec, &CODECAPI_AVEncCommonMeanBitRate, value)
                                    .context("update hardware bitrate");
                            let failed = result.is_err();
                            let _ = reply.send(result);
                            failed
                        }
                    };
                    if failed {
                        break;
                    }
                }
            })?;
        wait.recv_timeout(Duration::from_secs(5))??;
        Ok(Self {
            tx,
            device: device.clone(),
            source: (geometry.width, geometry.height),
            budget,
        })
    }
    pub fn matches(&self, device: &ID3D11Device, budget: Budget, geometry: Geometry) -> bool {
        self.device == *device
            && self.budget == budget
            && self.source == (geometry.width, geometry.height)
    }
    pub fn size(&self) -> (usize, usize) {
        (self.budget.width as usize, self.budget.height as usize)
    }
    pub fn encode(&mut self, texture: &ID3D11Texture2D, idr: bool) -> anyhow::Result<EncodedFrame> {
        self.submit(texture, None, idr)
    }
    pub fn encode_capture(
        &mut self,
        texture: &ID3D11Texture2D,
        capture: &std::sync::Arc<crabgrab::prelude::VideoFrame>,
        idr: bool,
    ) -> anyhow::Result<EncodedFrame> {
        self.submit(texture, Some(capture.clone()), idr)
    }
    fn submit(
        &mut self,
        texture: &ID3D11Texture2D,
        capture: Option<std::sync::Arc<crabgrab::prelude::VideoFrame>>,
        idr: bool,
    ) -> anyhow::Result<EncodedFrame> {
        let (reply, wait) = std::sync::mpsc::sync_channel(1);
        self.tx.try_send(Request::Encode {
            texture: texture.clone(),
            capture,
            idr,
            reply,
        })?;
        wait.recv_timeout(DEADLINE + Duration::from_secs(1))?
    }
    pub fn set_bitrate(&mut self, value: u32) -> anyhow::Result<()> {
        let (reply, wait) = std::sync::mpsc::sync_channel(1);
        self.tx.try_send(Request::Bitrate { value, reply })?;
        wait.recv_timeout(DEADLINE)?
    }
}

struct Session {
    transform: IMFTransform,
    events: IMFMediaEventGenerator,
    codec: ICodecAPI,
    _activation: Activation,
    _manager: IMFDXGIDeviceManager,
    device: ID3D11Device,
    video_device: ID3D11VideoDevice,
    video_context: ID3D11VideoContext1,
    enumerator: ID3D11VideoProcessorEnumerator,
    processor: ID3D11VideoProcessor,
    source: (u32, u32),
    budget: Budget,
    started: Instant,
    last_timestamp: i64,
    input_credits: u32,
    limits: Limits,
    video_codec: VideoCodec,
}
impl Session {
    pub fn new(
        device: &ID3D11Device,
        geometry: Geometry,
        budget: Budget,
        bitrate: u32,
        limits: Limits,
        codec: VideoCodec,
    ) -> anyhow::Result<Self> {
        let _apartment = Apartment::enter()?;
        startup()?;
        anyhow::ensure!(
            budget.width > 0
                && budget.height > 0
                && budget.width <= 3840
                && budget.height <= 2160
                && budget.width.is_multiple_of(2)
                && budget.height.is_multiple_of(2)
                && (1..=120).contains(&budget.fps),
            "invalid hardware encoder budget"
        );
        anyhow::ensure!(
            geometry.width > 0
                && geometry.height > 0
                && geometry.width <= 8192
                && geometry.height <= 8192,
            "invalid GPU source geometry"
        );
        anyhow::ensure!(
            budget.width.div_ceil(16) * budget.height.div_ceil(16) <= limits.max_fs
                && budget.width.div_ceil(16) * budget.height.div_ceil(16) * budget.fps
                    <= limits.max_mbps,
            "hardware budget exceeds negotiated limits"
        );
        let video_device: ID3D11VideoDevice = device.cast()?;
        let context = unsafe { device.GetImmediateContext()? };
        let multithread: ID3D11Multithread = context.cast()?;
        unsafe {
            multithread.SetMultithreadProtected(true);
        }
        let video_context: ID3D11VideoContext1 = context.cast()?;
        let desc = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
            InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
            InputFrameRate: DXGI_RATIONAL {
                Numerator: budget.fps,
                Denominator: 1,
            },
            InputWidth: geometry.width,
            InputHeight: geometry.height,
            OutputFrameRate: DXGI_RATIONAL {
                Numerator: budget.fps,
                Denominator: 1,
            },
            OutputWidth: budget.width,
            OutputHeight: budget.height,
            Usage: D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
        };
        let enumerator = unsafe { video_device.CreateVideoProcessorEnumerator(&desc)? };
        anyhow::ensure!(
            unsafe { enumerator.CheckVideoProcessorFormat(DXGI_FORMAT_B8G8R8A8_UNORM)? }
                & D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_INPUT.0 as u32
                != 0,
            "GPU BGRA input unsupported"
        );
        anyhow::ensure!(
            unsafe { enumerator.CheckVideoProcessorFormat(DXGI_FORMAT_NV12)? }
                & D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_OUTPUT.0 as u32
                != 0,
            "GPU NV12 output unsupported"
        );
        let processor = unsafe { video_device.CreateVideoProcessor(&enumerator, 0)? };
        let src = RECT {
            left: 0,
            top: 0,
            right: geometry.width as i32,
            bottom: geometry.height as i32,
        };
        let dst = RECT {
            left: 0,
            top: 0,
            right: budget.width as i32,
            bottom: budget.height as i32,
        };
        unsafe {
            video_context.VideoProcessorSetStreamFrameFormat(
                &processor,
                0,
                D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
            );
            video_context.VideoProcessorSetStreamAutoProcessingMode(&processor, 0, false);
            video_context.VideoProcessorSetStreamSourceRect(&processor, 0, true, Some(&src));
            video_context.VideoProcessorSetStreamDestRect(&processor, 0, true, Some(&dst));
            video_context.VideoProcessorSetOutputTargetRect(&processor, true, Some(&dst));
            video_context.VideoProcessorSetStreamColorSpace1(
                &processor,
                0,
                DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709,
            );
            video_context.VideoProcessorSetOutputColorSpace1(
                &processor,
                DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709,
            );
        }
        let mut token = 0;
        let mut manager = None;
        unsafe {
            MFCreateDXGIDeviceManager(&mut token, &mut manager)?;
        }
        let manager = manager.context("DXGI device manager missing")?;
        unsafe {
            manager.ResetDevice(device, token)?;
        }
        let activations = enumerate(codec)?;
        anyhow::ensure!(
            activations.count <= 128,
            "too many hardware encoder registrations"
        );
        anyhow::ensure!(
            activations.count == 0 || !activations.ptr.is_null(),
            "hardware encoder list missing"
        );
        let mut failure = anyhow::anyhow!(
            "no hardware {} MFT available",
            codec.as_str().to_ascii_uppercase()
        );
        for index in 0..activations.count as usize {
            let Some(activation) = (unsafe { &*activations.ptr.add(index) }).clone() else {
                continue;
            };
            let activation = Activation(activation);
            match configure(&activation.0, &manager, budget, bitrate, limits, codec) {
                Ok((transform, events, codec_api)) => {
                    return Ok(Self {
                        transform,
                        events,
                        codec: codec_api,
                        _activation: activation,
                        _manager: manager,
                        device: device.clone(),
                        video_device,
                        video_context,
                        enumerator,
                        processor,
                        source: (geometry.width, geometry.height),
                        budget,
                        started: Instant::now(),
                        last_timestamp: -1,
                        input_credits: 0,
                        limits,
                        video_codec: codec,
                    })
                }
                Err(error) => failure = error,
            }
        }
        Err(failure.context(format!(
            "hardware {} initialization failed",
            codec.as_str().to_ascii_uppercase()
        )))
    }
    pub fn encode(&mut self, texture: &ID3D11Texture2D, idr: bool) -> anyhow::Result<EncodedFrame> {
        let _apartment = Apartment::enter()?;
        let deadline = Instant::now() + DEADLINE;
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        unsafe {
            texture.GetDesc(&mut desc);
        }
        anyhow::ensure!(
            desc.Width >= self.source.0
                && desc.Height >= self.source.1
                && desc.Format == DXGI_FORMAT_B8G8R8A8_UNORM
                && unsafe { texture.GetDevice()? } == self.device,
            "GPU capture texture changed"
        );
        while self.input_credits == 0 {
            self.event(deadline)
                .context("wait for hardware input credit")?;
        }
        if idr {
            set_u32(&self.codec, &CODECAPI_AVEncVideoForceKeyFrame, 1)?;
        }
        // Each DXGI sample owns its output texture. Never overwrite a surface
        // that a hardware MFT may retain for its reference pictures.
        let nv12_desc = D3D11_TEXTURE2D_DESC {
            Width: self.budget.width,
            Height: self.budget.height,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_NV12,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
            ..Default::default()
        };
        let mut nv12 = None;
        unsafe {
            self.device
                .CreateTexture2D(&nv12_desc, None, Some(&mut nv12))?;
        }
        let nv12 = nv12.context("NV12 texture missing")?;
        let input_desc = D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC {
            FourCC: 0,
            ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D,
            ..Default::default()
        };
        let output_desc = D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
            ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D,
            ..Default::default()
        };
        let mut input_view = None;
        let mut output_view = None;
        unsafe {
            self.video_device.CreateVideoProcessorInputView(
                texture,
                &self.enumerator,
                &input_desc,
                Some(&mut input_view),
            )?;
            self.video_device.CreateVideoProcessorOutputView(
                &nv12,
                &self.enumerator,
                &output_desc,
                Some(&mut output_view),
            )?;
        }
        let mut stream = D3D11_VIDEO_PROCESSOR_STREAM {
            Enable: BOOL(1),
            pInputSurface: ManuallyDrop::new(input_view),
            ..Default::default()
        };
        let blit = unsafe {
            self.video_context.VideoProcessorBlt(
                &self.processor,
                output_view.as_ref().context("NV12 output view missing")?,
                0,
                std::slice::from_ref(&stream),
            )
        };
        unsafe {
            ManuallyDrop::drop(&mut stream.pInputSurface);
        }
        blit?;
        // Flush GPU commands before handing the same device to the MFT worker;
        // device multithread protection serializes access to its immediate context.
        unsafe {
            self.device.GetImmediateContext()?.Flush();
        }
        let sample = unsafe { MFCreateSample()? };
        let buffer = unsafe { MFCreateDXGISurfaceBuffer(&ID3D11Texture2D::IID, &nv12, 0, false)? };
        let timestamp = (self.started.elapsed().as_nanos() / 100).min(i64::MAX as u128) as i64;
        let timestamp = timestamp.max(self.last_timestamp + 1);
        self.last_timestamp = timestamp;
        unsafe {
            sample.AddBuffer(&buffer)?;
            sample.SetSampleTime(timestamp)?;
            sample.SetSampleDuration(10_000_000 / self.budget.fps as i64)?;
            self.transform
                .ProcessInput(0, &sample, 0)
                .context("submit NV12 surface")?;
        }
        self.input_credits -= 1;
        loop {
            if self
                .event(deadline)
                .context("wait for encoded hardware output")?
                == METransformHaveOutput.0 as u32
            {
                if let Some(frame) = self.output(idr).context("read encoded hardware output")? {
                    anyhow::ensure!(
                        !idr || frame.keyframe,
                        "hardware encoder ignored IDR request"
                    );
                    return Ok(frame);
                }
                // An asynchronous MFT consumes one HaveOutput credit even on a
                // stream-change notification. Wait for its replacement event
                // before calling ProcessOutput again (Intel rejects early calls).
            }
        }
    }
    fn event(&mut self, deadline: Instant) -> anyhow::Result<u32> {
        loop {
            anyhow::ensure!(
                Instant::now() < deadline,
                "hardware encoder response timed out"
            );
            match unsafe { self.events.GetEvent(MF_EVENT_FLAG_NO_WAIT) } {
                Ok(event) => {
                    let kind = unsafe { event.GetType()? };
                    unsafe {
                        event
                            .GetStatus()?
                            .ok()
                            .with_context(|| format!("hardware event {kind} failed"))?;
                    }
                    if kind == METransformNeedInput.0 as u32 {
                        self.input_credits = self.input_credits.saturating_add(1);
                        anyhow::ensure!(self.input_credits <= 16, "excess hardware input credits");
                    }
                    return Ok(kind);
                }
                Err(error) if error.code() == MF_E_NO_EVENTS_AVAILABLE => {
                    std::thread::sleep(Duration::from_millis(1))
                }
                Err(error) => return Err(error.into()),
            }
        }
    }
    fn output(&mut self, require_idr: bool) -> anyhow::Result<Option<EncodedFrame>> {
        let info = unsafe { self.transform.GetOutputStreamInfo(0)? };
        let sample = if info.dwFlags & MFT_OUTPUT_STREAM_PROVIDES_SAMPLES.0 as u32 == 0 {
            anyhow::ensure!(
                info.cbSize > 0 && info.cbSize <= MAX_BITSTREAM,
                "invalid hardware output allocation"
            );
            let sample = unsafe { MFCreateSample()? };
            let buffer = unsafe {
                MFCreateAlignedMemoryBuffer(info.cbSize, info.cbAlignment.saturating_sub(1))?
            };
            unsafe {
                sample.AddBuffer(&buffer)?;
            }
            Some(sample)
        } else {
            None
        };
        let mut output = MFT_OUTPUT_DATA_BUFFER {
            pSample: ManuallyDrop::new(sample),
            ..Default::default()
        };
        let mut status = 0;
        let result = unsafe {
            self.transform
                .ProcessOutput(0, std::slice::from_mut(&mut output), &mut status)
        };
        let sample = unsafe { ManuallyDrop::take(&mut output.pSample) };
        unsafe {
            ManuallyDrop::drop(&mut output.pEvents);
        }
        match result {
            Err(error) if error.code() == MF_E_TRANSFORM_STREAM_CHANGE => {
                // Preserve the negotiated output type instead of accepting a
                // driver's new profile/level or geometry above receiver limits.
                let current = unsafe { self.transform.GetOutputCurrentType(0)? };
                unsafe {
                    self.transform.SetOutputType(0, &current, 0)?;
                }
                return Ok(None);
            }
            Err(error) => return Err(error.into()),
            Ok(()) => {}
        }
        let sample = sample.context("hardware encoder emitted no sample")?;
        let buffer = unsafe { sample.ConvertToContiguousBuffer()? };
        let length = unsafe { buffer.GetCurrentLength()? };
        anyhow::ensure!(
            length > 0 && length <= MAX_BITSTREAM,
            "invalid hardware bitstream length"
        );
        let mut bytes = std::ptr::null_mut();
        unsafe {
            buffer.Lock(&mut bytes, None, None)?;
        }
        let annex_b = unsafe { std::slice::from_raw_parts(bytes, length as usize).to_vec() };
        unsafe {
            buffer.Unlock()?;
        }
        let info = crate::annexb::inspect(&annex_b, self.video_codec, self.limits)?;
        anyhow::ensure!(
            !require_idr || info.independent,
            "hardware encoder ignored independent IDR request"
        );
        Ok(Some(EncodedFrame {
            annex_b,
            keyframe: info.keyframe,
            duration: self.budget.frame_time(),
        }))
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        let _apartment = Apartment::enter();
        unsafe {
            let _ = self.transform.ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0);
            let _ = self
                .transform
                .ProcessMessage(MFT_MESSAGE_NOTIFY_END_STREAMING, 0);
        }
    }
}

fn set_u32(codec: &ICodecAPI, key: &GUID, value: u32) -> windows::core::Result<()> {
    let mut variant = VARIANT::default();
    unsafe {
        (*variant.Anonymous.Anonymous).vt = VT_UI4;
        (*variant.Anonymous.Anonymous).Anonymous.ulVal = value;
        codec.SetValue(key, &variant)
    }
}
fn set_bool(codec: &ICodecAPI, key: &GUID, value: bool) -> windows::core::Result<()> {
    let mut variant = VARIANT::default();
    unsafe {
        (*variant.Anonymous.Anonymous).vt = VT_BOOL;
        (*variant.Anonymous.Anonymous).Anonymous.boolVal = VARIANT_BOOL(if value { -1 } else { 0 });
        codec.SetValue(key, &variant)
    }
}
fn configure(
    activation: &IMFActivate,
    manager: &IMFDXGIDeviceManager,
    budget: Budget,
    bitrate: u32,
    limits: Limits,
    video_codec: VideoCodec,
) -> anyhow::Result<(IMFTransform, IMFMediaEventGenerator, ICodecAPI)> {
    unsafe {
        let transform: IMFTransform = activation.ActivateObject()?;
        let attributes = transform.GetAttributes()?;
        anyhow::ensure!(
            attributes.GetUINT32(&MF_TRANSFORM_ASYNC)? != 0,
            "hardware MFT must be asynchronous"
        );
        attributes.SetUINT32(&MF_TRANSFORM_ASYNC_UNLOCK, 1)?;
        anyhow::ensure!(
            attributes.GetUINT32(&MF_SA_D3D11_AWARE)? != 0,
            "hardware encoder cannot accept D3D11 surfaces"
        );
        attributes.SetUINT32(&MF_LOW_LATENCY, 1)?;
        transform.ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, manager.as_raw() as usize)?;
        let codec: ICodecAPI = transform.cast()?;
        set_bool(&codec, &CODECAPI_AVLowLatencyMode, true)?;
        set_u32(&codec, &CODECAPI_AVEncMPVDefaultBPictureCount, 0)?;
        // CBR is eAVEncCommonRateControlMode_CBR. Both supported profiles are
        // low-latency Main/Baseline streams without B pictures.
        set_u32(&codec, &CODECAPI_AVEncCommonRateControlMode, 0)?;
        let output = media_type(output_subtype(video_codec), budget)?;
        output.SetUINT32(&MF_MT_AVG_BITRATE, bitrate.min(limits.max_bitrate))?;
        let profile = match video_codec {
            VideoCodec::H264 => 66,
            VideoCodec::H265 => 1,
        };
        output.SetUINT32(&MF_MT_MPEG2_PROFILE, profile)?;
        output.SetUINT32(&MF_MT_MPEG2_LEVEL, limits.level as u32)?;
        transform.SetOutputType(0, &output, 0)?;
        let input = media_type(MFVideoFormat_NV12, budget)?;
        transform.SetInputType(0, &input, 0)?;
        // Configure this after both media types are selected. Some MFTs reject
        // codec controls before they know the input and output profile.
        set_u32(
            &codec,
            &CODECAPI_AVEncMPVGOPSize,
            HARDWARE_GOP_FRAMES.min(budget.fps.saturating_mul(2)),
        )
        .context("hardware encoder rejected GOP configuration")?;
        let events: IMFMediaEventGenerator = transform.cast()?;
        transform.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)?;
        transform.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)?;
        Ok((transform, events, codec))
    }
}
fn media_type(subtype: GUID, budget: Budget) -> windows::core::Result<IMFMediaType> {
    unsafe {
        let media = MFCreateMediaType()?;
        media.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
        media.SetGUID(&MF_MT_SUBTYPE, &subtype)?;
        media.SetUINT64(
            &MF_MT_FRAME_SIZE,
            (budget.width as u64) << 32 | budget.height as u64,
        )?;
        media.SetUINT64(&MF_MT_FRAME_RATE, (budget.fps as u64) << 32 | 1)?;
        media.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, 1u64 << 32 | 1)?;
        media.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
        media.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709.0 as u32)?;
        media.SetUINT32(&MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709.0 as u32)?;
        media.SetUINT32(&MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709.0 as u32)?;
        media.SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235.0 as u32)?;
        Ok(media)
    }
}

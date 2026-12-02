//! Component-local platform choice. It is not a public capability document.
use std::{
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use crate::{
    traits::{CapturePrecision, Geometry, PointerMapping},
    video::{Budget, Frame},
};

/// Both SCK and WGC accept bounded BGRA surfaces. Larger native modes are fit
/// proportionally instead of fabricating a per-platform hard-coded ceiling.
pub const MAX_CAPTURE_DIMENSION: u32 = 8192;

/// Deterministic reproduction hook for a host that temporarily refuses
/// capture, such as the Windows UAC secure desktop or the lock screen. It is
/// inert unless the component process was started with
/// `TASK_HANDOFF_DESKTOP_CAPTURE_FAULT_MS`, so normal sessions never observe
/// the injected failure.
///
/// The outage starts `TASK_HANDOFF_DESKTOP_CAPTURE_FAULT_AFTER_MS` after the
/// first capture request (default 2s). `TASK_HANDOFF_DESKTOP_CAPTURE_FAULT_INTERVAL_MS`
/// repeats the outage after that gap; leave it unset for a single outage.
struct CaptureFault {
    outage: Duration,
    interval: Option<Duration>,
    phase: FaultPhase,
}

enum FaultPhase {
    Armed(Instant),
    Failing(Instant),
    Done,
}

impl CaptureFault {
    fn from_env() -> Option<Self> {
        let after = duration_from_env("TASK_HANDOFF_DESKTOP_CAPTURE_FAULT_AFTER_MS")
            .unwrap_or(Duration::from_secs(2));
        Some(Self {
            outage: duration_from_env("TASK_HANDOFF_DESKTOP_CAPTURE_FAULT_MS")?,
            interval: duration_from_env("TASK_HANDOFF_DESKTOP_CAPTURE_FAULT_INTERVAL_MS"),
            phase: FaultPhase::Armed(Instant::now() + after),
        })
    }

    fn fail(&mut self, now: Instant) -> bool {
        match self.phase {
            FaultPhase::Armed(start) => {
                if now < start {
                    return false;
                }
                self.phase = FaultPhase::Failing(now + self.outage);
                true
            }
            FaultPhase::Failing(end) => {
                if now < end {
                    return true;
                }
                self.phase = self
                    .interval
                    .and_then(|gap| end.checked_add(gap))
                    .map(FaultPhase::Armed)
                    .unwrap_or(FaultPhase::Done);
                false
            }
            FaultPhase::Done => false,
        }
    }
}

fn duration_from_env(name: &str) -> Option<Duration> {
    let millis = std::env::var(name).ok()?.trim().parse::<u64>().ok()?;
    (millis > 0).then(|| Duration::from_millis(millis))
}

fn capture_fault() -> Option<&'static Mutex<CaptureFault>> {
    static FAULT: OnceLock<Option<Mutex<CaptureFault>>> = OnceLock::new();
    FAULT
        .get_or_init(|| CaptureFault::from_env().map(Mutex::new))
        .as_ref()
}

fn injected_capture_failure() -> Option<anyhow::Error> {
    let fault = capture_fault()?;
    let mut fault = fault
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    fault
        .fail(Instant::now())
        .then(|| crate::error::BackendError::CaptureUnavailable.into())
}

pub fn resolve_capture_size(
    native_width: u32,
    native_height: u32,
    precision: CapturePrecision,
    native_scale_x: f64,
    native_scale_y: f64,
) -> anyhow::Result<(u32, u32)> {
    anyhow::ensure!(
        native_width > 0
            && native_height > 0
            && native_scale_x.is_finite()
            && native_scale_y.is_finite()
            && native_scale_x > 0.0
            && native_scale_y > 0.0,
        crate::error::BackendError::InvalidGeometry
    );
    let (width, height) = match precision {
        CapturePrecision::Auto => (native_width as f64, native_height as f64),
        CapturePrecision::Performance => (
            native_width as f64 / native_scale_x,
            native_height as f64 / native_scale_y,
        ),
    };
    anyhow::ensure!(
        width <= u32::MAX as f64 && height <= u32::MAX as f64,
        crate::error::BackendError::InvalidGeometry
    );
    let fit = (MAX_CAPTURE_DIMENSION as f64 / width)
        .min(MAX_CAPTURE_DIMENSION as f64 / height)
        .min(1.0);
    Ok((
        ((width * fit).round() as u32).max(1),
        ((height * fit).round() as u32).max(1),
    ))
}

/// Windows WGC reports physical pixels under per-monitor DPI V2. `Performance`
/// divides those physical pixels by this scale to capture at logical size:
/// 192 DPI (200% scaling) maps a 2880x1800 surface to 1440x900.
#[cfg(any(target_os = "windows", test))]
pub(crate) fn windows_scale_from_dpi(dpi: u32) -> f64 {
    const WINDOWS_BASE_DPI: f64 = 96.0;
    if dpi == 0 {
        return 1.0;
    }
    (dpi as f64 / WINDOWS_BASE_DPI).clamp(0.25, 4.0)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Control,
    Synthetic,
    Local,
    Virtual,
}
pub enum Source {
    Synthetic,
    #[cfg(target_os = "linux")]
    X11(Box<crate::platform::linux::Capture>),
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    Native(Box<crate::platform::native_capture::Capture>),
}

/// Hardware capture retains a GPU surface; software capture separates native
/// readback and CPU conversion to overlap them with the previous encoder frame.
#[cfg(target_os = "windows")]
pub enum CapturedFrame {
    Native(crate::traits::RawFrame),
    Ready(Frame),
}

impl Source {
    pub async fn local(show_cursor: bool) -> anyhow::Result<Self> {
        #[cfg(target_os = "linux")]
        {
            anyhow::ensure!(
                std::env::var("XDG_SESSION_TYPE").as_deref() != Ok("wayland"),
                crate::error::BackendError::WaylandUnsupported
            );
            let display = std::env::var("DISPLAY")
                .map_err(|_| anyhow::anyhow!(crate::error::BackendError::NoInteractiveSession))?;
            Ok(Self::X11(Box::new(crate::platform::linux::Capture::open(
                &crate::platform::linux::Config {
                    display,
                    cookie: None,
                    authority: None,
                    include_cursor: show_cursor,
                },
            )?)))
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            Ok(Self::Native(Box::new(
                crate::platform::native_capture::Capture::primary_display_with_cursor(show_cursor)
                    .await?,
            )))
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
        {
            anyhow::bail!(crate::error::BackendError::PlatformUnsupported)
        }
    }
    pub fn refresh_geometry(&mut self) -> anyhow::Result<Geometry> {
        #[cfg(target_os = "linux")]
        if let Self::X11(c) = self {
            return c.refresh_geometry();
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        if let Self::Native(c) = self {
            return c.refresh_geometry();
        }
        Ok(self.geometry())
    }
    pub fn set_capture_precision(&mut self, precision: CapturePrecision) -> anyhow::Result<bool> {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        if let Self::Native(c) = self {
            return c.set_capture_precision(precision);
        }
        let _ = precision;
        Ok(false)
    }
    /// Expected native buffer dimensions before conversion to the encoded
    /// budget. Input geometry remains the actuator rectangle returned above.
    pub fn capture_dimensions(&self) -> (u32, u32) {
        match self {
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            Self::Native(c) => c.capture_dimensions(),
            #[cfg(target_os = "linux")]
            Self::X11(c) => {
                let geometry = c.geometry();
                (geometry.width, geometry.height)
            }
            Self::Synthetic => {
                let geometry = self.geometry();
                (geometry.width, geometry.height)
            }
        }
    }
    pub fn geometry(&self) -> Geometry {
        match self {
            Self::Synthetic => Geometry {
                x: 0,
                y: 0,
                width: 640,
                height: 360,
                scale: 1.0,
            },
            #[cfg(target_os = "linux")]
            Self::X11(c) => c.geometry(),
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            Self::Native(c) => c.geometry(),
        }
    }
    /// Viewport mapping for the latest native frame. Menu popovers can extend
    /// the capture beyond the selected window and the encoded surface can
    /// contain letterbox bars, so pointer input cannot use one `Geometry`.
    #[cfg(target_os = "macos")]
    pub fn pointer_mapping(&self) -> Option<PointerMapping> {
        match self {
            Self::Native(c) => Some(c.pointer_mapping()),
            _ => None,
        }
    }
    #[cfg(not(target_os = "macos"))]
    pub fn pointer_mapping(&self) -> Option<PointerMapping> {
        None
    }
    pub fn frame(
        &mut self,
        index: u64,
        input: &crate::synthetic::SyntheticInput,
        _force: bool,
        budget: Budget,
    ) -> anyhow::Result<Option<Frame>> {
        if let Some(error) = injected_capture_failure() {
            return Err(error);
        }
        match self {
            Self::Synthetic => Ok(Some(Frame::I420(crate::video::scale_yuv(
                crate::synthetic::pattern(index, input),
                budget,
            )?))),
            #[cfg(target_os = "linux")]
            // XDamage controls native readback, while cached frames maintain
            // video cadence. A completely silent static track makes browser
            // jitter buffers wait for another frame and repeatedly request PLI.
            Self::X11(c) => c
                .frame(true)?
                .map(|raw| crate::video::from_bgra(raw, budget).map(Frame::I420))
                .transpose(),
            #[cfg(target_os = "macos")]
            Self::Native(c) => c.frame(_force),
            #[cfg(target_os = "windows")]
            Self::Native(c) => Ok(c.native_frame()?.map(Frame::D3d11)),
        }
    }
    /// Retain a Windows surface for hardware encoding, or read it back for the
    /// software pipeline. Synthetic sources already produce an I420 frame.
    #[cfg(target_os = "windows")]
    pub fn capture_stage(
        &mut self,
        index: u64,
        input: &crate::synthetic::SyntheticInput,
        force: bool,
        budget: Budget,
        gpu: bool,
    ) -> anyhow::Result<Option<CapturedFrame>> {
        if let Some(error) = injected_capture_failure() {
            return Err(error);
        }
        match self {
            Self::Synthetic => Ok(Some(CapturedFrame::Ready(Frame::I420(
                crate::video::scale_yuv(crate::synthetic::pattern(index, input), budget)?,
            )))),
            Self::Native(capture) if gpu => Ok(capture
                .native_frame()?
                .map(|frame| CapturedFrame::Ready(Frame::D3d11(frame)))),
            Self::Native(capture) => Ok(capture.frame(force)?.map(CapturedFrame::Native)),
        }
    }
    pub fn pause(&mut self) -> anyhow::Result<()> {
        match self {
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            Self::Native(c) => c.pause(),
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_keeps_native_pixels_and_performance_uses_logical_pixels() {
        assert_eq!(
            resolve_capture_size(5120, 2160, CapturePrecision::Auto, 2.0, 2.0).unwrap(),
            (5120, 2160)
        );
        assert_eq!(
            resolve_capture_size(5120, 2160, CapturePrecision::Performance, 2.0, 2.0).unwrap(),
            (2560, 1080)
        );
        assert_eq!(
            resolve_capture_size(3839, 1619, CapturePrecision::Performance, 1.5, 1.5).unwrap(),
            (2559, 1079)
        );
        assert_eq!(
            resolve_capture_size(3840, 2160, CapturePrecision::Performance, 1.5, 1.5).unwrap(),
            (2560, 1440)
        );
    }

    #[test]
    fn oversized_native_capture_is_fit_without_changing_aspect_ratio() {
        let (width, height) =
            resolve_capture_size(10240, 5760, CapturePrecision::Auto, 2.0, 2.0).unwrap();
        assert_eq!((width, height), (8192, 4608));
        assert!((width as i64 * 2880 - height as i64 * 5120).abs() <= 2 * (5120 + 2880));
    }

    #[test]
    fn windows_dpi_maps_to_physical_to_logical_scale() {
        assert_eq!(windows_scale_from_dpi(96), 1.0);
        assert_eq!(windows_scale_from_dpi(120), 1.25);
        assert_eq!(windows_scale_from_dpi(144), 1.5);
        assert_eq!(windows_scale_from_dpi(192), 2.0);
        assert_eq!(windows_scale_from_dpi(0), 1.0);

        let scale = windows_scale_from_dpi(192);
        assert_eq!(
            resolve_capture_size(2880, 1800, CapturePrecision::Performance, scale, scale).unwrap(),
            (1440, 900)
        );
        assert_eq!(
            resolve_capture_size(2880, 1800, CapturePrecision::Auto, scale, scale).unwrap(),
            (2880, 1800)
        );
    }

    #[test]
    fn capture_fault_opens_closes_and_repeats() {
        let start = Instant::now();
        let mut fault = CaptureFault {
            outage: Duration::from_millis(300),
            interval: Some(Duration::from_millis(200)),
            phase: FaultPhase::Armed(start + Duration::from_millis(100)),
        };
        assert!(!fault.fail(start));
        assert!(fault.fail(start + Duration::from_millis(100)));
        assert!(fault.fail(start + Duration::from_millis(399)));
        assert!(!fault.fail(start + Duration::from_millis(400)));
        assert!(!fault.fail(start + Duration::from_millis(599)));
        assert!(fault.fail(start + Duration::from_millis(600)));
    }

    #[test]
    fn capture_fault_stops_after_one_window_without_interval() {
        let start = Instant::now();
        let mut fault = CaptureFault {
            outage: Duration::from_millis(100),
            interval: None,
            phase: FaultPhase::Armed(start),
        };
        assert!(fault.fail(start));
        assert!(!fault.fail(start + Duration::from_millis(100)));
        assert!(!fault.fail(start + Duration::from_secs(60)));
    }

    #[test]
    fn capture_fault_opens_on_a_late_tick() {
        let start = Instant::now();
        let mut fault = CaptureFault {
            outage: Duration::from_millis(100),
            interval: None,
            phase: FaultPhase::Armed(start + Duration::from_millis(50)),
        };
        assert!(fault.fail(start + Duration::from_secs(5)));
    }
}

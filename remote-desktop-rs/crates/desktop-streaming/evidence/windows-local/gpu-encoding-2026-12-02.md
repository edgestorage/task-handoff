# Windows GPU encoding acceptance (2026-12-02)

Local adapter: Intel Graphics, driver 32.0.101.8860. Native capture was
1366x768 during final acceptance. No screen pixels or input contents are saved.

The automatic Windows path retains WGC D3D11 surfaces, scales/converts BGRA
to limited-range BT.709 NV12 with the D3D11 video processor, and submits DXGI
samples to a hardware-only, D3D11-aware Media Foundation H.264 MFT. The actual
encoder reported by the native probe is `mediafoundation`. Only compressed
bytes are copied to CPU memory on the successful hardware path.

## Checks

- `cargo test -p desktop-streaming --test windows_gpu -- --ignored --nocapture`
  passed. Owned synthetic 1920x1080 color bars were encoded at 320x180/30 and
  1920x1080/60. OpenH264 independently decoded requested IDRs; resolution,
  BT.709 Y/U/V values, baseline profile, negotiated level, and live bitrate
  changes were checked.
- `cargo run -p desktop-streaming --bin desktop-native-probe -- --hardware`
  passed using real desktop surfaces. Three phases (native/60, 720 cap/30,
  native/60), bitrate changes, independently decodable IDRs, and explicit
  software readback/encoding passed. The debug build averaged 11-14 ms per
  capture/encode operation, including encoder initialization on phase changes.
- The final release probe also passed; its raw numeric result is
  [gpu-native-release-2026-12-02.json](gpu-native-release-2026-12-02.json).
  Startup was 193 ms. Mean capture/encode operation times across the three
  phases were 12.01, 11.04 and 12.83 ms, including encoder recreation in each
  phase. Maximum operation times were 102-110 ms. These are local processing
  timings, not network latency or delivered viewer FPS.
- The four native capture tests passed in one process with
  `cargo test -p desktop-streaming --test windows_native -- --ignored --nocapture --test-threads=1 --skip wgc_window_catalog_capture_and_input_lease_share_geometry`.
  This covers direct window capture, display capture, owned popup composition,
  and maximize/restore/resize capture.
- `cargo test -p desktop-streaming --test encoder --test video --test codec --test fallback_chain --quiet`
  passed all 22 tests.
- Rust formatting and scoped `git diff HEAD --check` passed.

## Compatibility fixes

Intel's asynchronous MFT requires another HaveOutput event after a stream
change before ProcessOutput can be called again. Force-keyframe expects a
VT_UI4 codec property. Encoder interfaces stay on one COM worker; each output
sample owns its NV12 surface, and submitted WGC frames remain retained by the
worker even if the caller times out.

The native sequence initially crashed while a later thread used the cached
AppCapability activation factory. A debugger identified AppCapability::Create
in the crash stack. Permission checks now initialize COM and acquire a fresh
factory for each call. The four-test native sequence then passed. The capture
closed flag also now uses swap(true), so it actually latches termination.

## Limits

The input-lease native test was blocked by the OS `Shell_SystemDim` overlay
and correctly rejected input with WINDOW_FOCUS_REQUIRED. Four WebRTC
negotiation unit tests failed with Windows network error 10065; the other 48
library tests passed. Full-suite success and network-delivered viewer FPS are
not claimed. Hardware failure automatically selects OpenH264 for the rest of
the stream with a fresh IDR; the native probe explicitly checks software
selection/readback, without injecting a device/driver failure.

The managed live component was not replaced or restarted by this work.
Release binaries are built in `remote-desktop-rs/target/release`; local
encoding acceptance does not establish a deployment or signing result.

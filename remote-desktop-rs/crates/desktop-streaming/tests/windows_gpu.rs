#![cfg(target_os = "windows")]
//! Explicit GPU acceptance uses owned synthetic color bars; no desktop pixels.
use anyhow::Context;
use desktop_streaming::{
    codec::{Limits, VideoCodec},
    platform::windows_encoder::Encoder,
    traits::Geometry,
    video::Budget,
};
use openh264::formats::YUVSource;
use windows::Win32::Graphics::{Direct3D::*, Direct3D11::*, Dxgi::Common::*};

#[test]
#[ignore = "requires a Windows GPU with a D3D11-aware hardware H.264 encoder"]
fn gpu_scaling_preserves_bt709_colors_and_emits_independent_requested_idrs() -> anyhow::Result<()> {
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
    let device = device.unwrap();
    let colors = [
        [0, 0, 255, 255],
        [0, 255, 0, 255],
        [255, 0, 0, 255],
        [255, 255, 255, 255],
        [0, 0, 0, 255],
    ];
    let mut bgra = vec![0u8; 1920 * 1080 * 4];
    for row in bgra.chunks_exact_mut(1920 * 4) {
        for (x, pixel) in row.chunks_exact_mut(4).enumerate() {
            pixel.copy_from_slice(&colors[x / 384]);
        }
    }
    let desc = D3D11_TEXTURE2D_DESC {
        Width: 1920,
        Height: 1080,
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
        SysMemPitch: 1920 * 4,
        SysMemSlicePitch: 0,
    };
    let mut texture = None;
    unsafe {
        device.CreateTexture2D(&desc, Some(&data), Some(&mut texture))?;
    }
    let texture = texture.unwrap();
    let geometry = Geometry {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
        scale: 1.0,
    };
    let limits = Limits::parse("packetization-mode=1;profile-level-id=42e02a")?;
    for budget in [
        Budget {
            width: 320,
            height: 180,
            fps: 30,
        },
        Budget {
            width: 1920,
            height: 1080,
            fps: 60,
        },
    ] {
        let mut encoder = Encoder::new(
            &device,
            geometry,
            budget,
            4_000_000,
            limits,
            VideoCodec::H264,
        )
        .context("initialize synthetic hardware encoder")?;
        let mut decoder = openh264::decoder::Decoder::new()?;
        for index in 0..10 {
            if index == 5 {
                encoder.set_bitrate(2_000_000)?;
            }
            let idr = matches!(index, 0 | 3 | 7);
            let frame = encoder
                .encode(&texture, idr)
                .with_context(|| format!("encode synthetic frame {index} at {} fps", budget.fps))?;
            assert!(!idr || frame.keyframe, "requested IDR missing");
            if frame.keyframe {
                decoder = openh264::decoder::Decoder::new()?;
            }
            let decoded = decoder.decode(&frame.annex_b)?.expect("GPU frame decodes");
            assert_eq!(
                decoded.dimensions(),
                (budget.width as usize, budget.height as usize)
            );
            let (ys, us, vs) = decoded.strides();
            for (bar, expected) in [
                [63, 102, 240],
                [173, 42, 26],
                [32, 240, 118],
                [235, 128, 128],
                [16, 128, 128],
            ]
            .iter()
            .enumerate()
            {
                let x = (bar * 2 + 1) * budget.width as usize / 10;
                let y = budget.height as usize / 2;
                for (actual, expected) in [
                    decoded.y()[y * ys + x],
                    decoded.u()[y / 2 * us + x / 2],
                    decoded.v()[y / 2 * vs + x / 2],
                ]
                .iter()
                .zip(expected)
                {
                    assert!(
                        (*actual as i32 - *expected).abs() <= 8,
                        "GPU color matrix/range changed: {actual} vs {expected}"
                    );
                }
            }
            let sps = openh264::nal_units(&frame.annex_b).find_map(|nal| {
                let offset = if nal.starts_with(&[0, 0, 0, 1]) {
                    4
                } else if nal.starts_with(&[0, 0, 1]) {
                    3
                } else {
                    0
                };
                (nal.get(offset).is_some_and(|byte| byte & 31 == 7)).then_some(&nal[offset..])
            });
            if let Some(sps) = sps {
                assert_eq!(sps[1], 66, "baseline profile required");
                assert!(sps[3] <= limits.level, "SPS exceeds negotiated level");
            }
        }
    }
    Ok(())
}

#[test]
#[ignore = "requires a Windows GPU with a D3D11-aware hardware HEVC encoder"]
fn gpu_pipeline_emits_packetizable_main_profile_hevc() -> anyhow::Result<()> {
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
    let device = device.unwrap();
    let bgra = vec![32u8; 640 * 360 * 4];
    let desc = D3D11_TEXTURE2D_DESC {
        Width: 640,
        Height: 360,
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
        SysMemPitch: 640 * 4,
        SysMemSlicePitch: 0,
    };
    let mut texture = None;
    unsafe {
        device.CreateTexture2D(&desc, Some(&data), Some(&mut texture))?;
    }
    let geometry = Geometry {
        x: 0,
        y: 0,
        width: 640,
        height: 360,
        scale: 1.0,
    };
    let budget = Budget {
        width: 640,
        height: 360,
        fps: 60,
    };
    let limits = Limits {
        level: 123,
        max_fs: 4_096,
        max_mbps: 1_000_000,
        max_bitrate: 8_000_000,
    };
    let mut encoder = Encoder::new(
        &device,
        geometry,
        budget,
        4_000_000,
        limits,
        VideoCodec::H265,
    )?;
    let idr = encoder.encode(texture.as_ref().unwrap(), true)?;
    assert!(idr.keyframe, "requested HEVC IDR missing");
    assert!(!idr.annex_b.is_empty());
    use rtc::rtp::{codec::h265::HevcPayloader, packetizer::Payloader};
    let mut packetizer = HevcPayloader::default();
    let packets = packetizer.payload(1_200, &bytes::Bytes::from(idr.annex_b))?;
    assert!(!packets.is_empty(), "HEVC encoder output did not packetize");

    // The driver used to insert an IDR every 8-15 frames. Two seconds at
    // 60 fps may contain one periodic IDR, but not a stream of them.
    let periodic_keyframes = (0..120)
        .filter_map(|_| encoder.encode(texture.as_ref().unwrap(), false).ok())
        .filter(|frame| frame.keyframe)
        .count();
    assert!(
        periodic_keyframes <= 1,
        "configured GOP was ignored: {periodic_keyframes} keyframes in 120 frames"
    );
    Ok(())
}

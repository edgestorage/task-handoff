use desktop_streaming::{
    annexb::{from_avcc, from_avcc_for, inspect},
    codec::{Limits, VideoCodec},
};
#[test]
fn every_native_idr_repeats_parameters_and_interframes_preserve_nals() {
    let parameters = vec![vec![0x67, 0x42], vec![0x68, 0x12]];
    for width in [1, 2, 4] {
        let mut data = vec![0; width];
        data[width - 1] = 2;
        data.extend([0x65, 0xaa]);
        let (out, idr) = from_avcc(&data, width, &parameters).unwrap();
        assert!(idr);
        assert_eq!(
            out,
            vec![0, 0, 0, 1, 0x67, 0x42, 0, 0, 0, 1, 0x68, 0x12, 0, 0, 0, 1, 0x65, 0xaa]
        );
    }
    assert_eq!(
        from_avcc(&[0, 0, 0, 2, 0x41, 0xab], 4, &[]).unwrap(),
        (vec![0, 0, 0, 1, 0x41, 0xab], false)
    );
}
#[test]
fn malformed_lengths_and_incomplete_idrs_cannot_enter_rtp() {
    for data in [
        &[][..],
        &[0, 0, 0],
        &[0, 0, 0, 0],
        &[0, 0, 0, 4, 0x41],
        &[255, 255, 255, 255],
        &[0, 0, 0, 1, 0xe5],
    ] {
        assert!(from_avcc(data, 4, &[]).is_err());
    }
    assert!(from_avcc(&[0, 0, 0, 1, 0x65], 4, &[]).is_err());
    assert!(from_avcc(&[0, 0, 1, 0x41], 3, &[]).is_err());
}

#[test]
fn hevc_keyframes_repeat_vps_sps_pps_and_detect_irap_nals() {
    let parameters = vec![
        vec![0x40, 0x01, 0xaa],
        vec![0x42, 0x01, 0xbb],
        vec![0x44, 0x01, 0xcc],
    ];
    let mut data = vec![0, 0, 0, 3, 0x26, 0x01, 0xdd];
    let (out, keyframe) = from_avcc_for(&data, 4, &parameters, VideoCodec::H265).unwrap();
    assert!(keyframe);
    assert_eq!(
        out,
        vec![
            0, 0, 0, 1, 0x40, 0x01, 0xaa, 0, 0, 0, 1, 0x42, 0x01, 0xbb, 0, 0, 0, 1, 0x44, 0x01,
            0xcc, 0, 0, 0, 1, 0x26, 0x01, 0xdd,
        ]
    );

    data = vec![0, 0, 0, 3, 0x02, 0x01, 0xee];
    assert_eq!(
        from_avcc_for(&data, 4, &parameters, VideoCodec::H265).unwrap(),
        (vec![0, 0, 0, 1, 0x02, 0x01, 0xee], false)
    );
    assert!(from_avcc_for(&data, 0, &parameters, VideoCodec::H265).is_err());
    assert!(from_avcc_for(
        &[0, 0, 0, 2, 0x26, 0x01],
        4,
        &parameters[..2],
        VideoCodec::H265
    )
    .is_err());
}

fn h265_keyframe(level: u8, tier: u8, profile: u8) -> Vec<u8> {
    let mut sps = vec![0x42, 0x01, 0x01];
    sps.push((tier << 5) | profile);
    sps.extend([0; 10]);
    sps.push(level);
    let mut frame = Vec::new();
    for nal in [
        vec![0x40, 0x01, 0xaa],
        sps,
        vec![0x44, 0x01, 0xbb],
        vec![0x26, 0x01, 0xcc],
    ] {
        frame.extend_from_slice(&[0, 0, 0, 1]);
        frame.extend_from_slice(&nal);
    }
    frame
}

#[test]
fn hevc_inspection_enforces_main_profile_tier_level_and_parameter_sets() {
    let limits = Limits {
        level: 123,
        ..Limits::default()
    };
    assert_eq!(
        inspect(&h265_keyframe(120, 0, 1), VideoCodec::H265, limits).unwrap(),
        desktop_streaming::annexb::FrameInfo {
            keyframe: true,
            independent: true,
        }
    );

    for invalid in [
        h265_keyframe(156, 0, 1),
        h265_keyframe(120, 1, 1),
        h265_keyframe(120, 0, 2),
    ] {
        assert!(inspect(&invalid, VideoCodec::H265, limits).is_err());
    }
    let mut missing_pps = h265_keyframe(120, 0, 1);
    let pps = [0, 0, 0, 1, 0x44, 0x01, 0xbb];
    let position = missing_pps
        .windows(pps.len())
        .position(|window| window == pps)
        .unwrap();
    missing_pps.drain(position..position + pps.len());
    assert!(inspect(&missing_pps, VideoCodec::H265, limits).is_err());
    assert!(inspect(&[0, 0, 1, 0x42, 0x01], VideoCodec::H265, limits).is_err());
}

#[test]
fn hevc_cra_is_a_keyframe_but_not_a_fresh_stream_idr() {
    let limits = Limits {
        level: 123,
        ..Limits::default()
    };
    let mut frame = h265_keyframe(120, 0, 1);
    let idr = [0, 0, 0, 1, 0x26, 0x01, 0xcc];
    let position = frame
        .windows(idr.len())
        .position(|window| window == idr)
        .unwrap();
    frame.splice(
        position..position + idr.len(),
        [0, 0, 0, 1, 0x2a, 0x01, 0xcc],
    );
    assert_eq!(
        inspect(&frame, VideoCodec::H265, limits).unwrap(),
        desktop_streaming::annexb::FrameInfo {
            keyframe: true,
            independent: false,
        }
    );
}

#[test]
fn h264_inspection_requires_its_sps_and_pps_on_every_idr() {
    let limits = Limits::default();
    let frame = [
        0, 0, 0, 1, 0x67, 0x42, 0xe0, 0x1f, 0, 0, 0, 1, 0x68, 0xce, 0, 0, 0, 1, 0x65, 0xaa,
    ];
    let info = inspect(&frame, VideoCodec::H264, limits).unwrap();
    assert!(info.keyframe && info.independent);
    let pps = [0, 0, 0, 1, 0x68, 0xce];
    let position = frame
        .windows(pps.len())
        .position(|window| window == pps)
        .unwrap();
    let mut missing_pps = frame.to_vec();
    missing_pps.drain(position..position + pps.len());
    assert!(inspect(&missing_pps, VideoCodec::H264, limits).is_err());
}

//! Container framing only: native encoders expose AVCC, RTP accepts Annex B.
//! Codec parsing/encoding remains in maintained native/OpenH264 libraries.
use crate::codec::{Limits, VideoCodec};

const MAX_FRAME: usize = 16 * 1024 * 1024;
pub fn from_avcc(
    data: &[u8],
    length_bytes: usize,
    parameters: &[Vec<u8>],
) -> anyhow::Result<(Vec<u8>, bool)> {
    from_avcc_for(data, length_bytes, parameters, VideoCodec::H264)
}

pub fn from_avcc_for(
    data: &[u8],
    length_bytes: usize,
    parameters: &[Vec<u8>],
    codec: VideoCodec,
) -> anyhow::Result<(Vec<u8>, bool)> {
    anyhow::ensure!(
        [1, 2, 4].contains(&length_bytes) && !data.is_empty() && data.len() <= MAX_FRAME,
        "invalid AVCC frame"
    );
    let mut rest = data;
    let mut payload = Vec::new();
    let mut idr = false;
    while !rest.is_empty() {
        anyhow::ensure!(rest.len() >= length_bytes, "truncated AVCC length");
        let length = rest[..length_bytes]
            .iter()
            .fold(0usize, |n, b| (n << 8) | *b as usize);
        rest = &rest[length_bytes..];
        anyhow::ensure!(
            length > 0 && length <= rest.len(),
            "invalid AVCC NAL length"
        );
        let nal = &rest[..length];
        rest = &rest[length..];
        match codec {
            VideoCodec::H264 => {
                anyhow::ensure!(nal[0] & 0x80 == 0, "invalid H264 NAL header");
                idr |= nal[0] & 0x1f == 5;
            }
            VideoCodec::H265 => {
                anyhow::ensure!(
                    nal.len() >= 2 && nal[0] & 0x80 == 0,
                    "invalid H265 NAL header"
                );
                let layer_id = ((nal[0] as u16 & 1) << 5) | (nal[1] as u16 >> 3);
                anyhow::ensure!(layer_id == 0, "H265 layer unsupported");
                idr |= matches!((nal[0] >> 1) & 0x3f, 16..=21);
            }
        }
        anyhow::ensure!(
            payload.len() + 4 + nal.len() <= MAX_FRAME,
            "AnnexB frame too large"
        );
        payload.extend_from_slice(&[0, 0, 0, 1]);
        payload.extend_from_slice(nal);
    }
    let mut output = Vec::new();
    if idr {
        let required: &[u8] = match codec {
            VideoCodec::H264 => &[7, 8],
            VideoCodec::H265 => &[32, 33, 34],
        };
        anyhow::ensure!(
            parameters.iter().all(|p| !p.is_empty())
                && required.iter().all(|required| parameters.iter().any(|p| {
                    match codec {
                        VideoCodec::H264 => p[0] & 0x1f == *required,
                        VideoCodec::H265 => p.len() >= 2 && (p[0] >> 1) & 0x3f == *required,
                    }
                })),
            "IDR parameters missing"
        );
        for nal in parameters {
            anyhow::ensure!(
                !nal.is_empty() && nal.len() <= 65536,
                "invalid parameter set"
            );
            anyhow::ensure!(
                output.len() + 4 + nal.len() <= MAX_FRAME,
                "parameter sets too large"
            );
            output.extend_from_slice(&[0, 0, 0, 1]);
            output.extend_from_slice(nal);
        }
    }
    anyhow::ensure!(
        output.len() + payload.len() <= MAX_FRAME,
        "AnnexB frame too large"
    );
    output.extend_from_slice(&payload);
    Ok((output, idr))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FrameInfo {
    /// An IRAP/IDR picture that the RTP layer must mark as a keyframe.
    pub keyframe: bool,
    /// An IDR that can start a fresh decoder without referencing an earlier GOP.
    pub independent: bool,
}

/// Validate the start-code framing and the sender guarantees needed by RTP.
/// Media Foundation drivers can accept an output type and still emit the wrong
/// profile or omit parameter sets, so those promises are checked before bytes
/// reach the packetizer.
pub fn inspect(data: &[u8], codec: VideoCodec, limits: Limits) -> anyhow::Result<FrameInfo> {
    anyhow::ensure!(
        !data.is_empty() && data.len() <= MAX_FRAME,
        "invalid AnnexB frame"
    );
    let mut keyframe = false;
    let mut independent = false;
    let mut has_vps = false;
    let mut has_sps = false;
    let mut has_pps = false;

    for nal in annex_b_units(data)? {
        match codec {
            VideoCodec::H264 => {
                anyhow::ensure!(nal[0] & 0x80 == 0, "invalid H264 NAL header");
                let nal_type = nal[0] & 0x1f;
                anyhow::ensure!(nal_type != 0, "invalid H264 NAL type");
                keyframe |= nal_type == 5;
                independent |= nal_type == 5;
                has_sps |= nal_type == 7;
                has_pps |= nal_type == 8;
                if nal_type == 7 {
                    anyhow::ensure!(
                        nal.len() >= 4 && nal[1] == 66 && nal[3] <= limits.level,
                        "H264 SPS exceeds negotiated profile or level"
                    );
                }
            }
            VideoCodec::H265 => {
                anyhow::ensure!(
                    nal.len() >= 2 && nal[0] & 0x80 == 0,
                    "invalid H265 NAL header"
                );
                let layer_id = ((nal[0] as u16 & 1) << 5) | (nal[1] as u16 >> 3);
                anyhow::ensure!(layer_id == 0, "H265 layer unsupported");
                let nal_type = (nal[0] >> 1) & 0x3f;
                anyhow::ensure!(nal_type != 0, "invalid H265 NAL type");
                keyframe |= matches!(nal_type, 16..=21);
                independent |= matches!(nal_type, 19 | 20);
                has_vps |= nal_type == 32;
                has_sps |= nal_type == 33;
                has_pps |= nal_type == 34;
                if nal_type == 33 {
                    validate_h265_sps(nal, limits.level)?;
                }
            }
        }
    }

    if keyframe {
        match codec {
            VideoCodec::H264 => {
                anyhow::ensure!(has_sps && has_pps, "H264 keyframe parameters missing")
            }
            VideoCodec::H265 => anyhow::ensure!(
                has_vps && has_sps && has_pps,
                "H265 keyframe parameters missing"
            ),
        }
    }
    Ok(FrameInfo {
        keyframe,
        independent,
    })
}

fn annex_b_units(data: &[u8]) -> anyhow::Result<Vec<&[u8]>> {
    let (mut start, mut prefix) =
        find_start_code(data, 0).ok_or_else(|| anyhow::anyhow!("missing AnnexB start code"))?;
    anyhow::ensure!(
        data[..start].iter().all(|byte| *byte == 0),
        "junk before AnnexB start code"
    );
    let mut units = Vec::new();
    loop {
        let nal_start = start + prefix;
        let next = find_start_code(data, nal_start);
        let mut end = next.map_or(data.len(), |(position, _)| position);
        while end > nal_start && data[end - 1] == 0 {
            end -= 1;
        }
        anyhow::ensure!(end > nal_start, "empty AnnexB NAL");
        units.push(&data[nal_start..end]);
        let Some((next_start, next_prefix)) = next else {
            break;
        };
        anyhow::ensure!(next_start >= end, "invalid AnnexB start code");
        start = next_start;
        prefix = next_prefix;
    }
    Ok(units)
}

fn find_start_code(data: &[u8], from: usize) -> Option<(usize, usize)> {
    (from..data.len().saturating_sub(2)).find_map(|index| {
        if data[index..].starts_with(&[0, 0, 0, 1]) {
            Some((index, 4))
        } else if data[index..].starts_with(&[0, 0, 1]) {
            Some((index, 3))
        } else {
            None
        }
    })
}

fn validate_h265_sps(nal: &[u8], max_level: u8) -> anyhow::Result<()> {
    // SPS begins with the two-byte NAL header. Remove emulation-prevention
    // bytes, then read the general profile_tier_level fields from the RBSP.
    let rbsp = remove_emulation_prevention(&nal[2..]);
    let mut bits = BitReader::new(&rbsp);
    bits.skip(8)?; // sps_video_parameter_set_id, sub-layers, nesting flag
    let profile_space = bits.read(2)?;
    let tier = bits.read(1)?;
    let profile = bits.read(5)?;
    bits.skip(32 + 48)?; // compatibility and source/constraint flags
    let level = bits.read(8)? as u8;
    anyhow::ensure!(
        profile_space == 0 && tier == 0 && profile == 1,
        "H265 SPS is not Main profile"
    );
    anyhow::ensure!(level <= max_level, "H265 SPS exceeds negotiated level");
    Ok(())
}

fn remove_emulation_prevention(data: &[u8]) -> Vec<u8> {
    let mut output = Vec::with_capacity(data.len());
    let mut zeros = 0;
    for byte in data {
        if zeros >= 2 && *byte == 3 {
            zeros = 0;
            continue;
        }
        output.push(*byte);
        zeros = if *byte == 0 { zeros + 1 } else { 0 };
    }
    output
}

struct BitReader<'a> {
    data: &'a [u8],
    bit: usize,
}

impl<'a> BitReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, bit: 0 }
    }

    fn read(&mut self, count: usize) -> anyhow::Result<u32> {
        anyhow::ensure!(
            count <= 32 && self.bit + count <= self.data.len() * 8,
            format!(
                "truncated SPS at bit {} of {}",
                self.bit + count,
                self.data.len() * 8
            )
        );
        let mut value = 0u32;
        for _ in 0..count {
            let byte = self.data[self.bit / 8];
            let shift = 7 - self.bit % 8;
            value = (value << 1) | ((byte >> shift) & 1) as u32;
            self.bit += 1;
        }
        Ok(value)
    }

    fn skip(&mut self, count: usize) -> anyhow::Result<()> {
        anyhow::ensure!(self.bit + count <= self.data.len() * 8, "truncated SPS");
        self.bit += count;
        Ok(())
    }
}

/**
 * Binary payload framing shared by the node relay and the managed thctl
 * instance channel. The wire layout is intentionally small and stable; only
 * the byte limit is supplied by the owning channel profile.
 */
export const BINARY_STREAM_FRAME_MAGIC = 0xb2;
export const BINARY_STREAM_FRAME_VERSION = 2;
export const BINARY_STREAM_FRAME_HEADER_BYTES = 8;
export const BINARY_STREAM_FRAME_FLAG_BINARY = 0x01;
export const BINARY_STREAM_FRAME_FLAG_MORE = 0x02;

const KNOWN_FLAGS = BINARY_STREAM_FRAME_FLAG_BINARY | BINARY_STREAM_FRAME_FLAG_MORE;

export type BinaryStreamFrame = {
  streamId: number;
  data: Uint8Array;
  binary: boolean;
  more?: boolean;
};

export type BinaryStreamFrameLimits = {
  maxFrameBytes: number;
};

export function binaryStreamFrameError(code = "BINARY_STREAM_FRAME_INVALID") {
  return Object.assign(new Error("Binary stream frame is invalid."), { code, retryable: false });
}

export function isBinaryStreamFrame(raw: Uint8Array) {
  return raw.byteLength > 0 && raw[0] === BINARY_STREAM_FRAME_MAGIC;
}

export function encodeBinaryStreamFrame(frame: BinaryStreamFrame, limits: BinaryStreamFrameLimits): Uint8Array {
  if (!Number.isInteger(frame.streamId) || frame.streamId <= 0 || frame.streamId > 0xffff_ffff) throw binaryStreamFrameError();
  if (!Number.isInteger(limits.maxFrameBytes) || limits.maxFrameBytes <= 0) throw binaryStreamFrameError();
  if (frame.data.byteLength > limits.maxFrameBytes) throw binaryStreamFrameError("BINARY_STREAM_FRAME_TOO_LARGE");
  const encoded = new Uint8Array(BINARY_STREAM_FRAME_HEADER_BYTES + frame.data.byteLength);
  encoded[0] = BINARY_STREAM_FRAME_MAGIC;
  encoded[1] = BINARY_STREAM_FRAME_VERSION;
  encoded[2] = (frame.binary ? BINARY_STREAM_FRAME_FLAG_BINARY : 0) | (frame.more ? BINARY_STREAM_FRAME_FLAG_MORE : 0);
  new DataView(encoded.buffer).setUint32(3, frame.streamId, false);
  encoded.set(frame.data, BINARY_STREAM_FRAME_HEADER_BYTES);
  return encoded;
}

export function decodeBinaryStreamFrame(raw: Uint8Array, limits: BinaryStreamFrameLimits): BinaryStreamFrame {
  if (raw.byteLength < BINARY_STREAM_FRAME_HEADER_BYTES || raw[0] !== BINARY_STREAM_FRAME_MAGIC || raw[1] !== BINARY_STREAM_FRAME_VERSION) {
    throw binaryStreamFrameError();
  }
  const flags = raw[2];
  if ((flags & ~KNOWN_FLAGS) !== 0) throw binaryStreamFrameError();
  const data = raw.subarray(BINARY_STREAM_FRAME_HEADER_BYTES);
  if (data.byteLength > limits.maxFrameBytes) throw binaryStreamFrameError("BINARY_STREAM_FRAME_TOO_LARGE");
  const streamId = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(3, false);
  if (streamId === 0) throw binaryStreamFrameError("BINARY_STREAM_FRAME_STREAM_INVALID");
  return {
    streamId,
    data,
    binary: (flags & BINARY_STREAM_FRAME_FLAG_BINARY) !== 0,
    more: (flags & BINARY_STREAM_FRAME_FLAG_MORE) !== 0,
  };
}

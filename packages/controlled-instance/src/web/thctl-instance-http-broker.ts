import crypto from "node:crypto";
import {
  THCTL_INSTANCE_CLI_CREDENTIAL_ENV,
  THCTL_INSTANCE_CLI_ENDPOINT_ENV,
  THCTL_INSTANCE_STREAM_HIGH_WATER_BYTES,
  THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES,
  THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES,
  THCTL_INSTANCE_STREAM_MAX_STREAMS,
  THCTL_INSTANCE_STREAM_MAX_QUEUED_BYTES,
  ThctlInstanceStreamControlFrameSchema,
  decodeThctlInstanceStreamDataFrame,
  encodeThctlInstanceStreamDataFrame,
  type ThctlInstanceBrokerHttpRequest,
  type ThctlInstanceBrokerHttpResponse,
} from "@task-handoff/protocol/internal/thctl-instance-cli";
import {
  ThctlInstanceConnectionError,
  type ThctlConnectionChannelSocket,
} from "./thctl-instance-connection-service.ts";

const DEFAULT_HTTP_TIMEOUT_MS = 120_000;
const MAX_WS_PATH_BYTES = 4_096;
const MAX_WS_PENDING_FRAMES = 256;
const RESUME_CHECK_INTERVAL_MS = 20;

export type ThctlLocalWebSocket = {
  readyState?: number;
  bufferedAmount?: number;
  send(data: string | Uint8Array, options?: { binary?: boolean }, callback?: (error?: Error) => void): void;
  close(code?: number, reason?: string): void;
  on(event: "message" | "close" | "error", listener: (...args: unknown[]) => void): void;
  off?(event: "message" | "close" | "error", listener: (...args: unknown[]) => void): void;
  pause?(): void;
  resume?(): void;
};

export type ThctlHttpBrokerConnection = {
  controlPlaneId: string;
  displayName: string;
  authorizationRevision: number;
  state: "connecting" | "connected" | "disconnected";
  socket?: ThctlConnectionChannelSocket;
};

type PendingHttp = {
  controlPlaneId: string;
  streamId: number;
  resolve: (response: ThctlInstanceBrokerHttpResponse) => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
  abortCleanup?: () => void;
  status?: number;
  headers?: Record<string, string>;
  chunks: Uint8Array[];
  bytes: number;
};

type LocalWebSocketStream = {
  controlPlaneId: string;
  streamId: number;
  socket: ThctlLocalWebSocket;
  opened: boolean;
  closed: boolean;
  remotePaused: boolean;
  pending: Array<{ data: string | Uint8Array; binary: boolean }>;
  pendingBytes: number;
  incoming: Uint8Array[];
  incomingBytes: number;
  incomingBinary: boolean;
  pauseSent: boolean;
  resumeTimer?: ReturnType<typeof setTimeout>;
};

type Options = {
  connections: () => ThctlHttpBrokerConnection[];
  credential?: string;
  httpTimeoutMs?: number;
};

type StreamControlFrame = ReturnType<typeof ThctlInstanceStreamControlFrameSchema.parse>;

function sameSecret(left: string, right: string) {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return leftBytes.length === rightBytes.length && crypto.timingSafeEqual(leftBytes, rightBytes);
}

function channelOpen(socket: ThctlConnectionChannelSocket) {
  return socket.readyState === undefined || socket.readyState === 1;
}

function sendControl(socket: ThctlConnectionChannelSocket, value: unknown) {
  if (!channelOpen(socket)) {
    throw new ThctlInstanceConnectionError(
      "THCTL_CONNECTION_CHANNEL_UNAVAILABLE",
      "The Control Plane connection channel is not open.",
      409,
    );
  }
  socket.send(JSON.stringify(value));
}

function sendData(socket: ThctlConnectionChannelSocket, streamId: number, data: Uint8Array, binary: boolean, more: boolean) {
  if (!channelOpen(socket)) {
    throw new ThctlInstanceConnectionError(
      "THCTL_CONNECTION_CHANNEL_UNAVAILABLE",
      "The Control Plane connection channel is not open.",
      409,
    );
  }
  socket.send(encodeThctlInstanceStreamDataFrame({ streamId, data, binary, more }));
}

function bytes(value: unknown) {
  if (typeof value === "string") return Buffer.from(value, "utf8");
  if (Buffer.isBuffer(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return Buffer.from(String(value), "utf8");
}

function cleanHeaders(headers: Record<string, string>) {
  const blocked = new Set([
    "authorization", "cookie", "host", "connection", "upgrade", "content-length",
    "keep-alive", "transfer-encoding", "proxy-authorization", "proxy-connection",
    "sec-websocket-key", "sec-websocket-version", "sec-websocket-protocol",
    "x-task-handoff-control-plane-id", "x-task-handoff-user-id",
  ]);
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !blocked.has(name.toLowerCase())));
}

function normalizedTargetPath(path: string) {
  if (path.length > MAX_WS_PATH_BYTES || path.includes("\\") || path.startsWith("//")) return undefined;
  try {
    const url = new URL(path, "http://instance.local");
    if (url.origin !== "http://instance.local" || !url.pathname.startsWith("/api/")) return undefined;
    return { pathname: url.pathname, path: `${url.pathname}${url.search}` };
  } catch {
    return undefined;
  }
}

function webSocketTargetAllowed(pathname: string) {
  return pathname === "/api/events" || /^\/api\/controlled-instances\/[^/]+\/shell$/.test(pathname);
}

function isShellTarget(pathname: string) {
  return /^\/api\/controlled-instances\/[^/]+\/shell$/.test(pathname);
}

function chunks(data: Uint8Array, maxBytes: number): Uint8Array[] {
  if (data.byteLength === 0) return [];
  const result: Uint8Array[] = [];
  for (let offset = 0; offset < data.byteLength; offset += maxBytes) {
    result.push(data.subarray(offset, Math.min(data.byteLength, offset + maxBytes)));
  }
  return result;
}

/**
 * Instance-local bridge for ordinary `thctl` HTTP and WebSocket commands. The
 * credential is ambient to the controlled instance, while every stream still
 * requires a live Control Plane connection approved by the user. The broker
 * owns local stream selection and transport only; the Control Plane re-checks
 * every open against the current approver permissions.
 */
export class ThctlInstanceHttpBroker {
  private readonly connections: () => ThctlHttpBrokerConnection[];
  private readonly credential: string;
  private readonly httpTimeoutMs: number;
  private readonly pendingHttp = new Map<number, PendingHttp>();
  private readonly webSockets = new Map<number, LocalWebSocketStream>();
  private nextStreamId = 1;

  constructor(options: Options) {
    this.connections = options.connections;
    this.credential = options.credential?.trim() || crypto.randomBytes(32).toString("base64url");
    this.httpTimeoutMs = options.httpTimeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  }

  environment(endpoint: string): Record<string, string> {
    return {
      [THCTL_INSTANCE_CLI_ENDPOINT_ENV]: endpoint,
      [THCTL_INSTANCE_CLI_CREDENTIAL_ENV]: this.credential,
    };
  }

  availableConnections() {
    return this.connections().filter((connection) => connection.state === "connected" && connection.socket && channelOpen(connection.socket));
  }

  authenticate(credential: string) {
    if (!sameSecret(this.credential, credential)) {
      throw new ThctlInstanceConnectionError(
        "THCTL_INSTANCE_CREDENTIAL_INVALID",
        "The managed thctl instance credential is invalid.",
        403,
      );
    }
  }

  async forwardHttp(
    credential: string,
    request: ThctlInstanceBrokerHttpRequest,
    signal?: AbortSignal,
  ): Promise<ThctlInstanceBrokerHttpResponse> {
    this.authenticate(credential);
    if (!["GET", "HEAD"].includes(request.method) && request.writeConfirmed !== true) {
      throw new ThctlInstanceConnectionError(
        "THCTL_INSTANCE_WRITE_CONFIRMATION_REQUIRED",
        "This thctl command changes remote state and requires --yes.",
        400,
      );
    }
    const target = normalizedTargetPath(request.path);
    if (!target) {
      throw new ThctlInstanceConnectionError("THCTL_INSTANCE_ROUTE_FORBIDDEN", "Managed thctl requests must stay inside the Control Plane API.", 403);
    }
    const connection = this.selectConnection(request.controlPlaneId);
    const streamId = this.allocateStreamId();
    const body = request.bodyBase64 === undefined ? new Uint8Array() : Buffer.from(request.bodyBase64, "base64");
    if (body.byteLength > THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES) {
      throw new ThctlInstanceConnectionError("THCTL_INSTANCE_REQUEST_TOO_LARGE", "The managed thctl request body is too large.", 413);
    }
    return await new Promise<ThctlInstanceBrokerHttpResponse>((resolve, reject) => {
      let abortCleanup: (() => void) | undefined;
      const cleanup = () => {
        const pending = this.pendingHttp.get(streamId);
        if (pending) clearTimeout(pending.timer);
        pending?.abortCleanup?.();
        this.pendingHttp.delete(streamId);
      };
      const timer = setTimeout(() => {
        cleanup();
        this.trySend(connection, { type: "stream-cancel", streamId, reason: "Managed thctl request timed out." });
        reject(new ThctlInstanceConnectionError(
          "THCTL_INSTANCE_HTTP_TIMEOUT",
          "The Control Plane did not answer the managed thctl request in time.",
          504,
        ));
      }, this.httpTimeoutMs);
      timer.unref?.();
      const pending: PendingHttp = {
        controlPlaneId: connection.controlPlaneId,
        streamId,
        resolve: (response) => { cleanup(); resolve(response); },
        reject: (error) => { cleanup(); reject(error); },
        timer,
        chunks: [],
        bytes: 0,
      };
      this.pendingHttp.set(streamId, pending);
      const abort = () => {
        this.trySend(connection, { type: "stream-cancel", streamId, reason: "Managed thctl request was cancelled." });
        pending.reject(Object.assign(new Error("Managed thctl request was cancelled."), {
          code: "THCTL_INSTANCE_REQUEST_CANCELLED",
          statusCode: 499,
        }));
      };
      if (signal?.aborted) abort();
      else if (signal) {
        signal.addEventListener("abort", abort, { once: true });
        abortCleanup = () => signal.removeEventListener("abort", abort);
        pending.abortCleanup = abortCleanup;
      }
      try {
        sendControl(connection.socket!, {
          type: "stream-open",
          streamId,
          kind: "http",
          method: request.method,
          path: target.path,
          headers: cleanHeaders(request.headers),
          ...(request.writeConfirmed === undefined ? {} : { writeConfirmed: request.writeConfirmed }),
        });
        const parts = chunks(body, THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES);
        for (const [index, part] of parts.entries()) {
          sendData(connection.socket!, streamId, part, true, index < parts.length - 1);
        }
        sendControl(connection.socket!, { type: "stream-end", streamId });
      } catch (error) {
        pending.reject(error);
      }
    });
  }

  openLocalWebSocket(
    credential: string,
    socket: ThctlLocalWebSocket,
    input: { path: string; protocols: string[]; controlPlaneId?: string; writeConfirmed?: boolean },
  ) {
    this.authenticate(credential);
    const target = normalizedTargetPath(input.path);
    if (!target || !webSocketTargetAllowed(target.pathname)) {
      throw new ThctlInstanceConnectionError(
        "THCTL_INSTANCE_WEBSOCKET_FORBIDDEN",
        "This Control Plane WebSocket target is not available through the instance broker.",
        403,
      );
    }
    if (isShellTarget(target.pathname) && input.writeConfirmed !== true) {
      throw new ThctlInstanceConnectionError(
        "THCTL_INSTANCE_WRITE_CONFIRMATION_REQUIRED",
        "Interactive instance execution requires --yes.",
        400,
      );
    }
    const connection = this.selectConnection(input.controlPlaneId);
    const streamId = this.allocateStreamId();
    const stream: LocalWebSocketStream = {
      controlPlaneId: connection.controlPlaneId,
      streamId,
      socket,
      opened: false,
      closed: false,
      remotePaused: false,
      pending: [],
      pendingBytes: 0,
      incoming: [],
      incomingBytes: 0,
      incomingBinary: false,
      pauseSent: false,
    };
    this.webSockets.set(streamId, stream);
    const onMessage = (value: unknown, isBinary = false) => {
      if (stream.closed) return;
      const data = typeof value === "string" && !isBinary ? value : bytes(value);
      if (!stream.opened || stream.remotePaused) {
        const size = typeof data === "string" ? Buffer.byteLength(data, "utf8") : data.byteLength;
        if (stream.pending.length >= MAX_WS_PENDING_FRAMES || stream.pendingBytes + size > THCTL_INSTANCE_STREAM_MAX_QUEUED_BYTES) {
          this.failWebSocket(stream, 1013, "The local WebSocket consumer is too slow.");
          return;
        }
        stream.pending.push({ data, binary: Boolean(isBinary) });
        stream.pendingBytes += size;
        return;
      }
      this.sendApplicationData(connection, stream, data, Boolean(isBinary));
    };
    const onClose = (code?: unknown, reason?: unknown) => {
      if (stream.closed) return;
      stream.closed = true;
      this.webSockets.delete(streamId);
      const closeCode = typeof code === "number" && code >= 1000 && code <= 4999 ? code : 1000;
      const closeReason = Buffer.isBuffer(reason) ? reason.toString("utf8") : typeof reason === "string" ? reason : "";
      this.trySend(connection, { type: "stream-close", streamId, code: closeCode, reason: closeReason.slice(0, 123) });
    };
    const onError = () => onClose(1011, "Local WebSocket failed.");
    socket.on("message", onMessage);
    socket.on("close", onClose);
    socket.on("error", onError);
    try {
      sendControl(connection.socket!, {
        type: "stream-open",
        streamId,
        kind: "websocket",
        path: target.path,
        headers: {},
        protocols: input.protocols,
        ...(input.writeConfirmed === true ? { writeConfirmed: true } : {}),
      });
    } catch (error) {
      this.webSockets.delete(streamId);
      throw error;
    }
  }

  receiveControlFrame(controlPlaneId: string, frame: StreamControlFrame) {
    const stream = this.pendingHttp.get(frame.streamId) ?? this.webSockets.get(frame.streamId);
    if (!stream || stream.controlPlaneId !== controlPlaneId) return;
    switch (frame.type) {
      case "stream-opened":
        if (frame.kind === "http" && "resolve" in stream) {
          stream.status = frame.status;
          stream.headers = frame.headers;
        } else if (frame.kind === "websocket" && "opened" in stream) {
          stream.opened = true;
          this.flushWebSocket(stream);
        }
        return;
      case "stream-end":
        if ("resolve" in stream) this.completeHttp(stream);
        else this.closeLocalWebSocket(stream, 1000, "");
        return;
      case "stream-close":
        if ("reject" in stream) {
          this.rejectHttp(stream, Object.assign(new Error(frame.reason || "The Control Plane closed the managed thctl stream."), {
            code: "THCTL_INSTANCE_STREAM_CLOSED",
            statusCode: 409,
          }));
        } else {
          this.closeLocalWebSocket(stream, frame.code, frame.reason);
        }
        return;
      case "stream-cancel":
        if ("reject" in stream) {
          this.rejectHttp(stream, Object.assign(new Error(frame.reason || "The managed thctl stream was cancelled."), {
            code: "THCTL_INSTANCE_STREAM_CANCELLED",
            statusCode: 499,
          }));
        } else {
          this.closeLocalWebSocket(stream, 1000, frame.reason || "The Control Plane cancelled the WebSocket stream.");
        }
        return;
      case "stream-error":
        if ("reject" in stream) {
          this.rejectHttp(stream, Object.assign(new Error(frame.error.message), {
            code: frame.error.code,
            details: frame.error.details,
          }));
        } else {
          this.failWebSocket(stream, 1011, frame.error.message);
        }
        return;
      case "stream-pause":
        if ("pauseSent" in stream) {
          stream.remotePaused = true;
          stream.socket.pause?.();
        }
        return;
      case "stream-resume":
        if ("pauseSent" in stream) {
          stream.remotePaused = false;
          stream.socket.resume?.();
          this.flushWebSocket(stream);
        }
        return;
      default:
        return;
    }
  }

  receiveDataFrame(controlPlaneId: string, raw: Uint8Array) {
    let frame;
    try {
      frame = decodeThctlInstanceStreamDataFrame(raw);
    } catch {
      return;
    }
    const pending = this.pendingHttp.get(frame.streamId);
    if (pending && pending.controlPlaneId === controlPlaneId) {
      pending.bytes += frame.data.byteLength;
      if (pending.bytes > THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES) {
        this.rejectHttp(pending, Object.assign(new Error("The managed thctl response body is too large."), {
          code: "THCTL_INSTANCE_RESPONSE_TOO_LARGE",
          statusCode: 413,
        }));
        return;
      }
      pending.chunks.push(frame.data);
      return;
    }
    const stream = this.webSockets.get(frame.streamId);
    if (!stream || stream.controlPlaneId !== controlPlaneId) return;
    stream.incomingBinary ||= frame.binary;
    stream.incoming.push(frame.data);
    stream.incomingBytes += frame.data.byteLength;
    if (stream.incomingBytes > THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES) {
      this.failWebSocket(stream, 1013, "The Control Plane response message is too large.");
      return;
    }
    if (frame.more) return;
    const payload = Buffer.concat(stream.incoming.map((part) => Buffer.from(part.buffer, part.byteOffset, part.byteLength)));
    stream.incoming = [];
    stream.incomingBytes = 0;
    if (!stream.opened) {
      if (stream.pending.length >= MAX_WS_PENDING_FRAMES || stream.pendingBytes + payload.byteLength > THCTL_INSTANCE_STREAM_MAX_QUEUED_BYTES) {
        this.failWebSocket(stream, 1013, "The local WebSocket consumer is too slow.");
        return;
      }
      stream.pending.push({ data: payload, binary: stream.incomingBinary });
      stream.pendingBytes += payload.byteLength;
    } else {
      stream.socket.send(payload, { binary: stream.incomingBinary });
      this.checkLocalBackpressure(stream);
    }
    stream.incomingBinary = false;
  }

  channelClosed(controlPlaneId: string) {
    const error = new ThctlInstanceConnectionError(
      "THCTL_CONNECTION_DISCONNECTED",
      "The selected Control Plane connection disconnected; the request was not replayed.",
      409,
      { controlPlaneId },
    );
    for (const pending of [...this.pendingHttp.values()]) {
      if (pending.controlPlaneId === controlPlaneId) pending.reject(error);
    }
    for (const stream of [...this.webSockets.values()]) {
      if (stream.controlPlaneId === controlPlaneId) this.closeLocalWebSocket(stream, 1011, error.message);
    }
  }

  close() {
    const error = new ThctlInstanceConnectionError(
      "THCTL_CONNECTION_DISCONNECTED",
      "The controlled instance is shutting down.",
      409,
    );
    for (const pending of [...this.pendingHttp.values()]) pending.reject(error);
    for (const stream of [...this.webSockets.values()]) this.closeLocalWebSocket(stream, 1001, error.message);
  }

  private selectConnection(controlPlaneId?: string) {
    const available = this.availableConnections();
    if (controlPlaneId) {
      const selected = available.find((connection) => connection.controlPlaneId === controlPlaneId);
      if (selected) return selected;
      throw new ThctlInstanceConnectionError(
        "THCTL_CONNECTION_UNAVAILABLE",
        `Control Plane ${controlPlaneId} is not connected to this instance.`,
        409,
        { controlPlaneId },
      );
    }
    if (available.length === 1) return available[0]!;
    if (available.length === 0) {
      throw new ThctlInstanceConnectionError(
        "THCTL_CONNECTION_REQUIRED",
        "No approved Control Plane connection is ready. Call thctl_instance_connection before running thctl commands.",
        409,
      );
    }
    throw new ThctlInstanceConnectionError(
      "THCTL_CONNECTION_SELECTION_REQUIRED",
      "Multiple Control Plane connections are available; set TASK_HANDOFF_THCTL_CONTROL_PLANE_ID.",
      409,
      {
        available: available.map((connection) => ({
          controlPlaneId: connection.controlPlaneId,
          displayName: connection.displayName,
        })),
      },
    );
  }

  private allocateStreamId() {
    if (this.pendingHttp.size + this.webSockets.size >= THCTL_INSTANCE_STREAM_MAX_STREAMS) {
      throw new ThctlInstanceConnectionError(
        "THCTL_INSTANCE_STREAM_LIMIT",
        "Too many managed thctl streams are active.",
        429,
      );
    }
    for (let attempts = 0; attempts < THCTL_INSTANCE_STREAM_MAX_STREAMS; attempts += 1) {
      const streamId = this.nextStreamId;
      this.nextStreamId = streamId >= 0xffff_ffff ? 1 : streamId + 1;
      if (!this.pendingHttp.has(streamId) && !this.webSockets.has(streamId)) return streamId;
    }
    throw new ThctlInstanceConnectionError(
      "THCTL_INSTANCE_STREAM_LIMIT",
      "Too many managed thctl streams are active.",
      429,
    );
  }

  private completeHttp(pending: PendingHttp) {
    if (pending.status === undefined) {
      this.rejectHttp(pending, Object.assign(new Error("The Control Plane ended the managed thctl stream before response headers."), {
        code: "THCTL_INSTANCE_STREAM_PROTOCOL_ERROR",
        statusCode: 502,
      }));
      return;
    }
    const payload = Buffer.concat(pending.chunks.map((part) => Buffer.from(part.buffer, part.byteOffset, part.byteLength)));
    pending.resolve({ status: pending.status, headers: pending.headers ?? {}, bodyBase64: payload.toString("base64") });
  }

  private rejectHttp(pending: PendingHttp, error: unknown) {
    pending.reject(error);
  }

  private sendApplicationData(connection: ThctlHttpBrokerConnection, stream: LocalWebSocketStream, data: string | Uint8Array, binary: boolean) {
    const payload = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    if (payload.byteLength > THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES) {
      this.failWebSocket(stream, 1013, "The local WebSocket message is too large.");
      return;
    }
    try {
      const parts = chunks(payload, THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES);
      for (const [index, part] of parts.entries()) {
        sendData(connection.socket!, stream.streamId, part, binary, index < parts.length - 1);
      }
      this.checkLocalBackpressure(stream);
    } catch (error) {
      this.failWebSocket(stream, 1011, error instanceof Error ? error.message : String(error));
    }
  }

  private checkLocalBackpressure(stream: LocalWebSocketStream) {
    if (stream.closed) return;
    const connection = this.connections().find(
      (entry) => entry.controlPlaneId === stream.controlPlaneId && entry.socket && channelOpen(entry.socket),
    );
    if (!connection) return;
    const buffered = stream.socket.bufferedAmount ?? 0;
    if (!stream.pauseSent && buffered >= THCTL_INSTANCE_STREAM_HIGH_WATER_BYTES) {
      stream.pauseSent = true;
      this.trySend(connection, { type: "stream-pause", streamId: stream.streamId });
      this.scheduleResumeCheck(stream);
    } else if (stream.pauseSent && buffered <= THCTL_INSTANCE_STREAM_HIGH_WATER_BYTES / 2) {
      stream.pauseSent = false;
      if (stream.resumeTimer) clearTimeout(stream.resumeTimer);
      stream.resumeTimer = undefined;
      this.trySend(connection, { type: "stream-resume", streamId: stream.streamId });
    }
  }

  private flushWebSocket(stream: LocalWebSocketStream) {
    if (!stream.opened || stream.closed || stream.remotePaused) return;
    const connection = this.connections().find((entry) => entry.controlPlaneId === stream.controlPlaneId && entry.socket && channelOpen(entry.socket));
    if (!connection) return;
    for (const frame of stream.pending.splice(0)) {
      stream.pendingBytes -= typeof frame.data === "string" ? Buffer.byteLength(frame.data, "utf8") : frame.data.byteLength;
      this.sendApplicationData(connection, stream, frame.data, frame.binary);
    }
  }

  private closeLocalWebSocket(stream: LocalWebSocketStream, code: number, reason: string) {
    if (stream.closed) return;
    stream.closed = true;
    if (stream.resumeTimer) clearTimeout(stream.resumeTimer);
    stream.resumeTimer = undefined;
    this.webSockets.delete(stream.streamId);
    try { stream.socket.close(code, reason.slice(0, 123)); } catch { /* Already closed. */ }
    stream.pending = [];
    stream.pendingBytes = 0;
  }

  private scheduleResumeCheck(stream: LocalWebSocketStream) {
    if (stream.resumeTimer || stream.closed) return;
    stream.resumeTimer = setTimeout(() => {
      stream.resumeTimer = undefined;
      if (stream.closed || !stream.pauseSent) return;
      const connection = this.connections().find(
        (entry) => entry.controlPlaneId === stream.controlPlaneId && entry.socket && channelOpen(entry.socket),
      );
      if (!connection) return;
      if ((stream.socket.bufferedAmount ?? 0) <= THCTL_INSTANCE_STREAM_HIGH_WATER_BYTES / 2) {
        stream.pauseSent = false;
        this.trySend(connection, { type: "stream-resume", streamId: stream.streamId });
        return;
      }
      this.scheduleResumeCheck(stream);
    }, RESUME_CHECK_INTERVAL_MS);
    stream.resumeTimer.unref?.();
  }

  private failWebSocket(stream: LocalWebSocketStream, code: number, reason: string) {
    const connection = this.connections().find((entry) => entry.controlPlaneId === stream.controlPlaneId);
    if (connection?.socket) {
      this.trySend(connection, { type: "stream-error", streamId: stream.streamId, error: { code: "THCTL_INSTANCE_WEBSOCKET_FAILED", message: reason } });
    }
    this.closeLocalWebSocket(stream, code, reason);
  }

  private trySend(connection: ThctlHttpBrokerConnection, value: unknown) {
    try { if (connection.socket) sendControl(connection.socket, value); } catch { /* Channel teardown owns cleanup. */ }
  }
}

import crypto from "node:crypto";
import {
  THCTL_INSTANCE_CLI_CREDENTIAL_ENV,
  THCTL_INSTANCE_CLI_ENDPOINT_ENV,
  THCTL_INSTANCE_WEBSOCKET_ATTACHED,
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
import { bridgeWebSockets, closeWebSocket, type WebSocketLike } from "@task-handoff/protocol/websocket-bridge";
import {
  ThctlInstanceConnectionError,
  type ThctlConnectionChannelSocket,
} from "./thctl-instance-connection-service.ts";

const DEFAULT_HTTP_TIMEOUT_MS = 120_000;
const MAX_WS_PATH_BYTES = 4_096;
const MAX_WS_PENDING_FRAMES = 256;
const ATTACH_TIMEOUT_MS = 15_000;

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
  channel: ThctlConnectionChannelSocket;
  attachmentId: string;
  peer?: WebSocketLike;
  timer: ReturnType<typeof setTimeout>;
  pending: Array<{ data: string | Uint8Array; binary: boolean }>;
  pendingBytes: number;
  capture: (value: unknown, isBinary?: boolean) => void;
};

type Options = {
  connections: () => ThctlHttpBrokerConnection[];
  defaultControlPlaneId?: () => string | undefined;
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
  private readonly defaultControlPlaneId?: () => string | undefined;
  private readonly credential: string;
  private readonly httpTimeoutMs: number;
  private readonly pendingHttp = new Map<number, PendingHttp>();
  private readonly webSockets = new Map<number, LocalWebSocketStream>();
  private nextStreamId = 1;

  constructor(options: Options) {
    this.connections = options.connections;
    this.defaultControlPlaneId = options.defaultControlPlaneId;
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
    const attachmentId = crypto.randomBytes(32).toString("base64url");
    const stream: LocalWebSocketStream = {
      controlPlaneId: connection.controlPlaneId,
      streamId,
      socket,
      channel: connection.socket!,
      attachmentId,
      timer: setTimeout(() => this.closeLocalWebSocket(stream, 1011, "The Control Plane did not attach the WebSocket."), ATTACH_TIMEOUT_MS),
      pending: [],
      pendingBytes: 0,
      capture: (value, isBinary = false) => {
        const data = typeof value === "string" && !isBinary ? value : bytes(value);
        const size = typeof data === "string" ? Buffer.byteLength(data, "utf8") : data.byteLength;
        if (stream.pending.length >= MAX_WS_PENDING_FRAMES || stream.pendingBytes + size > THCTL_INSTANCE_STREAM_MAX_QUEUED_BYTES) {
          this.closeLocalWebSocket(stream, 1013, "Too much data queued before the WebSocket attached.");
          return;
        }
        stream.pending.push({ data, binary: Boolean(isBinary) });
        stream.pendingBytes += size;
      },
    };
    stream.timer.unref?.();
    this.webSockets.set(streamId, stream);
    const stopWaiting = () => {
      if (stream.peer || !this.webSockets.delete(streamId)) return;
      clearTimeout(stream.timer);
      this.trySend(connection, { type: "stream-cancel", streamId });
    };
    socket.on("message", stream.capture);
    socket.on("close", stopWaiting);
    socket.on("error", stopWaiting);
    try {
      sendControl(connection.socket!, {
        type: "stream-open",
        streamId,
        kind: "websocket",
        attachmentId,
        path: target.path,
        headers: {},
        protocols: input.protocols,
        ...(input.writeConfirmed === true ? { writeConfirmed: true } : {}),
      });
    } catch (error) {
      this.webSockets.delete(streamId);
      clearTimeout(stream.timer);
      throw error;
    }
  }

  attachWebSocket(controlPlaneId: string, attachmentId: string, peer: WebSocketLike) {
    const stream = [...this.webSockets.values()].find((entry) => entry.attachmentId === attachmentId && entry.controlPlaneId === controlPlaneId);
    const connection = this.availableConnections().find((entry) => entry.controlPlaneId === controlPlaneId);
    if (!stream || stream.peer || connection?.socket !== stream.channel) return false;
    stream.peer = peer;
    clearTimeout(stream.timer);
    stream.socket.off?.("message", stream.capture);
    peer.send(THCTL_INSTANCE_WEBSOCKET_ATTACHED, { binary: false });
    const release = () => { this.webSockets.delete(stream.streamId); };
    bridgeWebSockets(stream.socket as WebSocketLike, peer, {
      initialClientFrames: stream.pending.splice(0).map(({ data, binary }) => ({ data, isBinary: binary })),
      maxFrameBytes: THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES,
      maxTotalBytes: Number.POSITIVE_INFINITY,
      maxBufferedBytes: THCTL_INSTANCE_STREAM_MAX_QUEUED_BYTES,
      awaitWrites: true,
      onClientClose: release,
      onClientError: release,
      onUpstreamClose: release,
      onUpstreamError: release,
    });
    return true;
  }

  receiveControlFrame(controlPlaneId: string, frame: StreamControlFrame) {
    if (frame.type === "stream-error") {
      const socket = this.webSockets.get(frame.streamId);
      if (socket?.controlPlaneId === controlPlaneId) this.closeLocalWebSocket(socket, 1011, frame.error.message);
    }
    const pending = this.pendingHttp.get(frame.streamId);
    if (!pending || pending.controlPlaneId !== controlPlaneId) return;
    switch (frame.type) {
      case "stream-opened":
        if (frame.kind === "http") {
          pending.status = frame.status;
          pending.headers = frame.headers;
        }
        return;
      case "stream-end":
        this.completeHttp(pending);
        return;
      case "stream-error":
        pending.reject(Object.assign(new Error(frame.error.message), { code: frame.error.code, details: frame.error.details }));
        return;
      case "stream-close":
        pending.reject(new ThctlInstanceConnectionError("THCTL_INSTANCE_STREAM_CLOSED", frame.reason || "The Control Plane closed the managed thctl stream.", 409));
        return;
      case "stream-cancel":
        pending.reject(new ThctlInstanceConnectionError("THCTL_INSTANCE_STREAM_CANCELLED", frame.reason || "The managed thctl stream was cancelled.", 499));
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
  }

  channelClosed(controlPlaneId: string, code = 1011) {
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
      if (stream.controlPlaneId === controlPlaneId) this.closeLocalWebSocket(stream, code, error.message);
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
    const defaultControlPlaneId = this.defaultControlPlaneId?.()?.trim();
    if (defaultControlPlaneId) {
      const selected = available.find((connection) => connection.controlPlaneId === defaultControlPlaneId);
      if (selected) return selected;
      throw new ThctlInstanceConnectionError(
        "THCTL_CONNECTION_DEFAULT_UNAVAILABLE",
        `The default Control Plane ${defaultControlPlaneId} is not connected to this instance. Reconnect it or choose another default Control Plane; ordinary thctl commands do not fall back to another connection.`,
        409,
        {
          controlPlaneId: defaultControlPlaneId,
          available: available.map((connection) => ({
            controlPlaneId: connection.controlPlaneId,
            displayName: connection.displayName,
          })),
        },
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
      "Multiple Control Plane connections are available; choose a default Control Plane in the instance connection panel, or set TASK_HANDOFF_THCTL_CONTROL_PLANE_ID.",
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

  private closeLocalWebSocket(stream: LocalWebSocketStream, code: number, reason: string) {
    if (!this.webSockets.delete(stream.streamId)) return;
    clearTimeout(stream.timer);
    stream.socket.off?.("message", stream.capture);
    closeWebSocket(stream.socket as WebSocketLike, code, reason);
    if (stream.peer) closeWebSocket(stream.peer, code, reason);
  }

  private trySend(connection: ThctlHttpBrokerConnection, value: unknown) {
    try { if (connection.socket) sendControl(connection.socket, value); } catch { /* Channel teardown owns cleanup. */ }
  }
}

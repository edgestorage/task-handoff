import { EventEmitter } from "node:events";
import {
  THCTL_INSTANCE_CLI_WEBSOCKET_PATH,
  THCTL_INSTANCE_CLI_WEBSOCKET_SUBPROTOCOL,
  THCTL_INSTANCE_CONTROL_CHANNEL_PATH,
  THCTL_INSTANCE_CONTROL_CHANNEL_SUBPROTOCOL,
  THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES,
  THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES,
  THCTL_INSTANCE_STREAM_MAX_STREAMS,
  ThctlInstanceControlErrorSchema,
  ThctlInstanceControlFrameSchema,
  ThctlInstanceControlReadySchema,
  ThctlInstanceStreamControlFrameSchema,
  decodeThctlInstanceStreamDataFrame,
  encodeThctlInstanceStreamDataFrame,
  serializeThctlInstanceStreamTransportCapabilities,
} from "@task-handoff/protocol/internal/thctl-instance-cli";
import {
  THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER,
  THCTL_INSTANCE_CONNECTIONS_SNAPSHOT_PATH,
  THCTL_INSTANCE_CONNECTIONS_USER_HEADER,
  ThctlInstanceConnectionSnapshotSchema,
  thctlInstanceConnectionRevokePath,
} from "@task-handoff/protocol/thctl-instance-connections";
import {
  supportsThctlInstanceConnections,
  supportsThctlInstanceStreamTransport,
} from "@task-handoff/protocol/control-plane";
import { INSTANCE_SHELL_WEBSOCKET_SUBPROTOCOL } from "@task-handoff/protocol/instance-shell";
import type { ControlPlaneService } from "../application/service.ts";
import type { ControlPlaneAuth } from "../auth/service.ts";
import {
  assertCan,
  instanceScopeAllows,
  type ControlPlaneActor,
  type ControlPlaneUserAuthorizationContext,
} from "../auth/authorization.ts";
import type { NodeAgentWebSocket } from "../nodes/client.ts";
import type { ThctlInstanceApprovalRecord } from "./thctl-instance-approval-record.ts";
import type { ControlPlaneThctlInstanceApprovalCollection } from "../persistence/database/repository.ts";

const CONNECT_TIMEOUT_MS = 15_000;
const MAX_PENDING_FRAMES = 64;

export type ThctlInternalHttpRequest = {
  instanceId: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: Uint8Array;
};

export type ThctlInternalHttpResponse = {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
};

export type ThctlInternalHttpExecutor = (
  actor: ControlPlaneActor,
  request: ThctlInternalHttpRequest,
  signal?: AbortSignal,
) => Promise<ThctlInternalHttpResponse>;

export type ThctlLogicalWebSocket = {
  readonly OPEN: number;
  readyState: number;
  bufferedAmount: number;
  send(data: unknown, options?: { binary?: boolean }): void;
  close(code?: number, reason?: string): void;
  on(event: "message" | "close", listener: (...args: unknown[]) => void): void;
  emit(event: "message" | "close", ...args: unknown[]): boolean;
};

export type ThctlInternalWebSocketRequest = {
  path: string;
  headers: Record<string, string>;
  protocols: string[];
};

export type ThctlInternalWebSocketExecutor = (
  actor: ControlPlaneUserAuthorizationContext,
  request: ThctlInternalWebSocketRequest,
  socket: ThctlLogicalWebSocket,
) => void | Promise<void>;

type ApprovalBinding = ThctlInstanceApprovalRecord;

type ChannelState = {
  instanceId: string;
  active: boolean;
  connecting: boolean;
  socket?: PrivateSocket;
  ready?: { generation: string; revision: number };
  reconnectTimer?: ReturnType<typeof setTimeout>;
  handshakeTimer?: ReturnType<typeof setTimeout>;
  attempts: number;
  readyWaiters: Set<(ready: { generation: string; revision: number }) => void>;
};

type Logger = {
  info?: (data: unknown, message?: string) => void;
  warn?: (data: unknown, message?: string) => void;
};

export type ThctlInstanceConnectionAudit = {
  instanceId: string;
  controlPlaneId: string;
  approverUserId: string;
  requestId: string;
  method: string;
  path: string;
  ok: boolean;
  status?: number;
  errorCode?: string;
  streamId?: number;
  kind?: "http" | "websocket";
  closeReason?: string;
};

type LogicalStream = {
  streamId: number;
  controlPlaneId: string;
  kind: "http" | "websocket";
  path: string;
  method?: string;
  headers: Record<string, string>;
  writeConfirmed?: boolean;
  abort?: AbortController;
  socket?: LogicalWebSocket;
  actor?: ControlPlaneUserAuthorizationContext;
  ready?: Promise<void>;
  bodyChunks: Uint8Array[];
  bodyBytes: number;
  incomingChunks: Uint8Array[];
  incomingBytes: number;
  incomingBinary: boolean;
  paused: boolean;
  outbound: Array<{ data: Uint8Array; binary: boolean }>;
  outboundBytes: number;
  requestEnded?: boolean;
  startedAt: number;
};

type StreamOpenFrame = Extract<ReturnType<typeof ThctlInstanceStreamControlFrameSchema.parse>, { type: "stream-open" }>;
type StreamControlFrame = Exclude<ReturnType<typeof ThctlInstanceStreamControlFrameSchema.parse>, { type: "stream-open" }>;

type Options = {
  service: ControlPlaneService;
  auth: ControlPlaneAuth;
  executeHttp: ThctlInternalHttpExecutor;
  executeWebSocket?: ThctlInternalWebSocketExecutor;
  approvalStore: ControlPlaneThctlInstanceApprovalCollection;
  audit?: (event: ThctlInstanceConnectionAudit) => void | Promise<void>;
  logger?: Logger;
  now?: () => number;
  connectTimeoutMs?: number;
};

class PrivateSocket extends EventEmitter implements NodeAgentWebSocket {
  readonly OPEN = 1;
  readyState = 1;
  onIncoming?: (frame: unknown, isBinary: boolean) => void;
  onClosed?: (code?: number, reason?: string) => void;
  private closed = false;

  send(data: unknown, options?: { binary?: boolean }) {
    if (this.closed) return;
    this.onIncoming?.(data, options?.binary ?? (typeof data !== "string"));
  }

  close(code = 1000, reason = "Control Plane closed the instance connection.") {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.onClosed?.(code, reason);
    this.emit("close", code, reason);
  }

  toInstance(data: unknown) {
    if (!this.closed) this.emit("message", typeof data === "string" ? data : JSON.stringify(data), false);
  }

  toInstanceBinary(data: Uint8Array) {
    if (!this.closed) this.emit("message", data, true);
  }
}

class LogicalWebSocket extends EventEmitter implements ThctlLogicalWebSocket {
  readonly OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  readonly streamId: number;
  private readonly sendFrame: (streamId: number, data: Uint8Array, binary: boolean) => void;
  private readonly sendClose: (streamId: number, code: number, reason: string) => void;

  constructor(
    streamId: number,
    sendFrame: (streamId: number, data: Uint8Array, binary: boolean) => void,
    sendClose: (streamId: number, code: number, reason: string) => void,
  ) {
    super();
    this.streamId = streamId;
    this.sendFrame = sendFrame;
    this.sendClose = sendClose;
  }

  send(data: unknown, options?: { binary?: boolean }) {
    if (this.readyState !== this.OPEN) return;
    const binary = options?.binary ?? typeof data !== "string";
    const payload = typeof data === "string"
      ? Buffer.from(data, "utf8")
      : Buffer.isBuffer(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : ArrayBuffer.isView(data)
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : Buffer.from(String(data), "utf8");
    this.sendFrame(this.streamId, payload, binary);
  }

  close(code = 1000, reason = "") {
    if (this.readyState !== this.OPEN) return;
    this.readyState = 3;
    this.sendClose(this.streamId, code, reason);
    this.emit("close", code, reason);
  }

  receive(data: Uint8Array, binary: boolean) {
    if (this.readyState === this.OPEN) this.emit("message", binary ? data : Buffer.from(data).toString("utf8"), binary);
  }

  fail(code: number, reason: string) {
    if (this.readyState !== this.OPEN) return;
    this.readyState = 3;
    this.emit("close", code, reason);
  }
}

function channelError(code: string, message: string, statusCode = 409, details: Record<string, unknown> = {}) {
  return Object.assign(new Error(message), { code, statusCode, details });
}

function normalizedStreamPath(path: string) {
  if (path.length > 4_096 || path.includes("\\") || path.startsWith("//")) return undefined;
  try {
    const url = new URL(path, "https://control-plane.invalid");
    if (url.origin !== "https://control-plane.invalid" || !url.pathname.startsWith("/api/")) return undefined;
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

function streamChunks(data: Uint8Array) {
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < data.byteLength; offset += THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES) {
    chunks.push(data.subarray(offset, Math.min(data.byteLength, offset + THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES)));
  }
  return chunks;
}

function errorCode(error: unknown, fallback: string) {
  return error && typeof error === "object" && "code" in error ? String(error.code) : fallback;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

const AUTHORIZATION_FAILURE_CODES = new Set([
  "CONTROL_PLANE_USER_DISABLED",
  "CONTROL_PLANE_USER_NOT_FOUND",
  "CONTROL_PLANE_USER_ACCESS_REQUIRED",
  "CONTROL_PLANE_ROLE_INACTIVE",
  "CONTROL_PLANE_FORBIDDEN",
  "CONTROL_PLANE_RESOURCE_NOT_VISIBLE",
  "THCTL_CONNECTION_APPROVAL_IDENTITY_INACTIVE",
]);

function isAuthorizationFailure(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  return AUTHORIZATION_FAILURE_CODES.has(code);
}

/**
 * Owns the Control Plane side of one approved instance channel. It is not a
 * browser relay: the backend keeps the socket alive, reconnects with a bounded
 * backoff, and re-resolves the approver's current authorization for every
 * HTTP request. Requests are never replayed after a disconnect.
 */
export class ThctlInstanceConnectionChannel {
  private readonly service: ControlPlaneService;
  private readonly auth: ControlPlaneAuth;
  private readonly executeHttp: ThctlInternalHttpExecutor;
  private readonly executeWebSocket?: ThctlInternalWebSocketExecutor;
  private readonly approvalStore: ControlPlaneThctlInstanceApprovalCollection;
  private readonly audit?: Options["audit"];
  private readonly logger?: Logger;
  private readonly now: () => number;
  private readonly connectTimeoutMs: number;
  private readonly approvals = new Map<string, ApprovalBinding>();
  private readonly states = new Map<string, ChannelState>();
  private readonly streams = new Map<string, Map<number, LogicalStream>>();

  constructor(options: Options) {
    this.service = options.service;
    this.auth = options.auth;
    this.executeHttp = options.executeHttp;
    this.executeWebSocket = options.executeWebSocket;
    this.approvalStore = options.approvalStore;
    this.audit = options.audit;
    this.logger = options.logger;
    this.now = options.now || Date.now;
    this.connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  }

  approval(instanceId: string) {
    return this.approvals.get(instanceId);
  }

  async init() {
    const records = await this.approvalStore.list();
    for (const record of records) {
      this.approvals.set(record.instanceId, record);
      const state = this.state(record.instanceId);
      state.active = true;
      this.connect(state);
    }
  }

  async activate(instanceId: string, actor: ControlPlaneUserAuthorizationContext) {
    const instance = await this.requireAuthorizedInstance(instanceId, actor);
    this.assertStreamTransportSupported(instance.capabilities);
    const timestamp = new Date(this.now()).toISOString();
    const binding = await this.approvalStore.put({
      instanceId,
      userId: actor.userId,
      identityId: actor.identityId,
      approvedAt: timestamp,
      updatedAt: timestamp,
    });
    this.approvals.set(instanceId, binding);
    const state = this.state(instanceId);
    state.active = true;
    this.connect(state);
    return { instanceId, state: "connecting" as const };
  }

  async reconnect(instanceId: string) {
    const binding = this.approvals.get(instanceId);
    if (!binding) return;
    const actor = await this.currentActor(binding);
    await this.requireAuthorizedInstance(instanceId, actor);
    const state = this.state(instanceId);
    state.active = true;
    this.connect(state);
  }

  async waitUntilReady(instanceId: string, timeoutMs = this.connectTimeoutMs) {
    const state = this.state(instanceId);
    if (state.ready && state.socket?.readyState === 1) return state.ready;
    if (!state.active) throw channelError("THCTL_CONNECTION_NOT_ACTIVE", "The instance connection has no local approval.");
    return await new Promise<{ generation: string; revision: number }>((resolve, reject) => {
      const timer = setTimeout(() => {
        state.readyWaiters.delete(onReady);
        reject(channelError("THCTL_CONNECTION_TIMEOUT", "The instance connection did not become ready in time.", 504));
      }, timeoutMs);
      timer.unref?.();
      const onReady = (ready: { generation: string; revision: number }) => {
        clearTimeout(timer);
        resolve(ready);
      };
      state.readyWaiters.add(onReady);
    });
  }

  async revoke(instanceId: string) {
    await this.invalidateApproval(instanceId, channelError(
      "THCTL_CONNECTION_REVOKED",
      "The instance connection authorization was revoked.",
    ));
  }

  close() {
    for (const state of this.states.values()) {
      state.active = false;
      if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
      if (state.handshakeTimer) clearTimeout(state.handshakeTimer);
      state.reconnectTimer = undefined;
      state.handshakeTimer = undefined;
      state.socket?.close(1001, "The Control Plane is shutting down.");
    }
    this.states.clear();
  }

  async revalidateUser(userId: string) {
    for (const binding of [...this.approvals.values()]) {
      if (binding.userId !== userId) continue;
      try {
        const actor = await this.currentActor(binding);
        await this.requireAuthorizedInstance(binding.instanceId, actor);
      } catch (error) {
        if (!isAuthorizationFailure(error)) continue;
        await this.invalidateApproval(binding.instanceId, error, true);
      }
    }
  }

  private state(instanceId: string) {
    let state = this.states.get(instanceId);
    if (!state) {
      state = {
        instanceId,
        active: false,
        connecting: false,
        attempts: 0,
        readyWaiters: new Set(),
      };
      this.states.set(instanceId, state);
    }
    return state;
  }

  private async requireAuthorizedInstance(instanceId: string, actor: ControlPlaneUserAuthorizationContext) {
    const instance = await this.service.requireControlledInstance(instanceId, true);
    if (!instanceScopeAllows(actor.nodeScope, actor.instanceScope, instanceId, instance.nodeId)) {
      throw Object.assign(new Error("Controlled instance is not visible to this actor."), {
        statusCode: 404,
        code: "CONTROL_PLANE_RESOURCE_NOT_VISIBLE",
      });
    }
    assertCan(actor, "interactive-access", { type: "instance", id: instanceId, instanceId, nodeId: instance.nodeId });
    return instance;
  }

  private assertSupported(capabilities: unknown) {
    if (supportsThctlInstanceConnections(capabilities)) return;
    throw channelError("THCTL_CONNECTION_UNSUPPORTED", "Managed thctl connections are not supported by this instance.");
  }

  private assertStreamTransportSupported(capabilities: unknown) {
    this.assertSupported(capabilities);
    if (supportsThctlInstanceStreamTransport(capabilities)) return;
    throw channelError(
      "THCTL_STREAM_UNSUPPORTED",
      "This instance does not support the multiplexed managed thctl stream transport.",
    );
  }

  private async currentActor(binding: ApprovalBinding) {
    const current = await this.auth.users.authorization(binding.userId);
    const identity = await this.auth.users.store.identities.get(binding.identityId);
    if (!identity || identity.userId !== binding.userId) {
      throw channelError(
        "THCTL_CONNECTION_APPROVAL_IDENTITY_INACTIVE",
        "The identity that approved this instance connection is no longer active.",
        403,
      );
    }
    return {
      type: "user" as const,
      userId: current.userId,
      identityId: binding.identityId,
      roleIds: current.roleIds,
      permissionIds: current.permissionIds,
      nodeScope: current.nodeScope,
      instanceScope: current.instanceScope,
      authorizationRevision: current.authorizationRevision,
      requiresPasswordChange: false,
    };
  }

  private connect(state: ChannelState) {
    if (!state.active || state.connecting || state.socket?.readyState === 1) return;
    state.connecting = true;
    const binding = this.approvals.get(state.instanceId);
    if (!binding) {
      state.connecting = false;
      return;
    }
    void (async () => {
      let instance;
      try {
        const actor = await this.currentActor(binding);
        instance = await this.requireAuthorizedInstance(state.instanceId, actor);
        this.assertStreamTransportSupported(instance.capabilities);
      } catch (error) {
        state.connecting = false;
        const failure = error instanceof Error ? error : new Error(String(error));
        if (isAuthorizationFailure(error)) {
          this.logger?.warn?.({ instanceId: state.instanceId, error }, "thctl instance connection authorization is no longer valid");
          await this.invalidateApproval(state.instanceId, failure, true);
          return;
        }
        if (errorCode(error, "") === "THCTL_STREAM_UNSUPPORTED") {
          this.logger?.warn?.({ instanceId: state.instanceId, error }, "thctl instance connection requires stream transport support");
          state.active = false;
          return;
        }
        this.logger?.warn?.({ instanceId: state.instanceId, error }, "thctl instance connection is temporarily unavailable");
        this.scheduleReconnect(state);
        return;
      }

      const socket = new PrivateSocket();
      state.socket = socket;
      let closeReason: string | undefined;
      let closeCode: number | undefined;
      socket.onClosed = (code, reason) => {
        closeCode = code;
        closeReason = reason;
      };
      socket.onIncoming = (raw, isBinary) => this.receive(state, socket, raw, isBinary);
      socket.on("close", (code, reason) => {
        if (state.socket !== socket) return;
        if (state.handshakeTimer) clearTimeout(state.handshakeTimer);
        state.handshakeTimer = undefined;
        state.connecting = false;
        state.socket = undefined;
        state.ready = undefined;
        this.failAllStreams(state, "The instance connection channel closed.");
        if (!state.active) return;
        if (closeCode === 1008) {
          void this.invalidateApproval(state.instanceId, channelError(
            "THCTL_CONNECTION_AUTHORIZATION_REQUIRED",
            String(closeReason || "The instance no longer authorizes this Control Plane."),
          ));
          return;
        }
        this.scheduleReconnect(state);
      });
      try {
        await this.service.thctlInstanceConnectionsWebSocket(
          state.instanceId,
          socket,
          THCTL_INSTANCE_CLI_WEBSOCKET_PATH,
          [THCTL_INSTANCE_CLI_WEBSOCKET_SUBPROTOCOL],
          {
            [THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER]: this.service.proxyPrivateStore.controlPlaneId(),
            [THCTL_INSTANCE_CONNECTIONS_USER_HEADER]: binding.userId,
          },
        );
        socket.toInstance({
          type: "hello",
          protocolVersion: "2026-11-26",
          controlPlaneId: this.service.proxyPrivateStore.controlPlaneId(),
          displayName: this.controlPlaneDisplayName(),
          streamTransport: serializeThctlInstanceStreamTransportCapabilities(),
        });
      } catch (error) {
        state.connecting = false;
        state.socket = undefined;
        this.logger?.warn?.({ instanceId: state.instanceId, error }, "thctl instance connection could not be opened");
        this.scheduleReconnect(state);
        return;
      }
      state.handshakeTimer = setTimeout(() => {
        if (state.socket !== socket || state.ready) return;
        socket.close(1011, "The instance did not complete the connection handshake.");
      }, this.connectTimeoutMs);
      state.handshakeTimer.unref?.();
    })();
  }

  private receive(state: ChannelState, socket: PrivateSocket, raw: unknown, isBinary = false) {
    if (isBinary || (Buffer.isBuffer(raw) && raw.byteLength > 0 && raw[0] === 0xb2)) {
      this.receiveStreamData(state, raw instanceof Uint8Array ? raw : Buffer.from(raw as ArrayBuffer));
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(raw));
    } catch {
      this.logger?.warn?.({ instanceId: state.instanceId }, "invalid thctl instance connection JSON frame");
      return;
    }
    const frame = ThctlInstanceControlFrameSchema.safeParse(parsed);
    if (!frame.success) {
      this.logger?.warn?.({ instanceId: state.instanceId, issues: frame.error.issues.slice(0, 3) }, "invalid thctl instance connection frame");
      return;
    }
    switch (frame.data.type) {
      case "ready": {
        if (state.handshakeTimer) clearTimeout(state.handshakeTimer);
        state.handshakeTimer = undefined;
        state.connecting = false;
        state.attempts = 0;
        state.ready = { generation: frame.data.generation, revision: frame.data.revision };
        for (const waiter of state.readyWaiters) waiter(state.ready);
        state.readyWaiters.clear();
        return;
      }
      case "thctl.instance-connections.changed":
        if (state.ready) state.ready = { ...state.ready, revision: frame.data.revision };
        return;
      case "error":
        {
          const error = ThctlInstanceControlErrorSchema.parse(frame.data);
          this.logger?.warn?.({ instanceId: state.instanceId, code: error.code, message: error.message }, "instance rejected a thctl channel frame");
        }
        socket.close(1008, "The instance rejected the Control Plane channel frame.");
        return;
      default:
        break;
    }
    const streamFrame = ThctlInstanceStreamControlFrameSchema.safeParse(frame.data);
    if (!streamFrame.success) return;
    if (streamFrame.data.type === "stream-open") {
      void this.handleStreamOpen(state, socket, streamFrame.data);
      return;
    }
    this.handleStreamControl(state, socket, streamFrame.data);
  }

  private receiveStreamData(state: ChannelState, raw: Uint8Array) {
    let frame;
    try {
      frame = decodeThctlInstanceStreamDataFrame(raw);
    } catch (error) {
      this.logger?.warn?.({ instanceId: state.instanceId, error }, "invalid managed thctl stream data frame");
      return;
    }
    const stream = this.streams.get(state.instanceId)?.get(frame.streamId);
    if (!stream) return;
    if (stream.kind === "http") {
      stream.bodyBytes += frame.data.byteLength;
      if (stream.bodyBytes > THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES) {
        this.failStream(state, stream, "THCTL_INSTANCE_REQUEST_TOO_LARGE", "The managed thctl request body is too large.");
        return;
      }
      stream.bodyChunks.push(frame.data);
      return;
    }
    stream.incomingBinary ||= frame.binary;
    stream.incomingChunks.push(frame.data);
    stream.incomingBytes += frame.data.byteLength;
    if (stream.incomingBytes > THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES) {
      this.failStream(state, stream, "THCTL_INSTANCE_MESSAGE_TOO_LARGE", "The managed thctl WebSocket message is too large.");
      return;
    }
    if (frame.more) return;
    const payload = Buffer.concat(stream.incomingChunks.map((part) => Buffer.from(part.buffer, part.byteOffset, part.byteLength)));
    const binary = stream.incomingBinary;
    stream.incomingChunks = [];
    stream.incomingBytes = 0;
    stream.incomingBinary = false;
    stream.socket?.receive(payload, binary);
  }

  private handleStreamControl(state: ChannelState, socket: PrivateSocket, frame: StreamControlFrame) {
    const stream = this.streams.get(state.instanceId)?.get(frame.streamId);
    if (!stream) return;
    switch (frame.type) {
      case "stream-end":
        if (stream.kind === "http" && !stream.requestEnded) {
          stream.requestEnded = true;
          void this.finishHttpRequest(state, socket, stream);
        }
        return;
      case "stream-close":
        this.finishStream(state, stream);
        stream.socket?.fail(frame.code, frame.reason);
        return;
      case "stream-cancel":
        stream.abort?.abort();
        this.finishStream(state, stream);
        stream.socket?.fail(1000, frame.reason || "The managed thctl stream was cancelled.");
        return;
      case "stream-error": {
        const error = frame.error;
        stream.abort?.abort();
        this.finishStream(state, stream);
        stream.socket?.fail(1011, error.message);
        return;
      }
      case "stream-pause":
        stream.paused = true;
        return;
      case "stream-resume":
        stream.paused = false;
        this.flushLogicalStream(state, stream);
        return;
      case "stream-opened":
        return;
      default:
        return;
    }
  }

  private async handleStreamOpen(state: ChannelState, socket: PrivateSocket, open: StreamOpenFrame) {
    const streams = this.streams.get(state.instanceId) ?? new Map<number, LogicalStream>();
    this.streams.set(state.instanceId, streams);
    if (streams.size >= THCTL_INSTANCE_STREAM_MAX_STREAMS) {
      this.sendStreamError(socket, open.streamId, "THCTL_INSTANCE_STREAM_LIMIT", "Too many managed thctl streams are open.");
      return;
    }
    if (streams.has(open.streamId)) {
      this.sendStreamError(socket, open.streamId, "THCTL_INSTANCE_STREAM_DUPLICATE", "The managed thctl stream id is already open.");
      return;
    }
    const target = normalizedStreamPath(open.path);
    if (!target || (open.kind === "websocket" && !webSocketTargetAllowed(target.pathname))) {
      this.sendStreamError(socket, open.streamId, "THCTL_INSTANCE_ROUTE_FORBIDDEN", "This managed thctl route is not allowed.");
      return;
    }
    if (open.kind === "http" && !["GET", "HEAD"].includes(open.method) && open.writeConfirmed !== true) {
      this.sendStreamError(socket, open.streamId, "THCTL_INSTANCE_WRITE_CONFIRMATION_REQUIRED", "This managed thctl request did not confirm a write operation.");
      return;
    }
    if (open.kind === "websocket" && isShellTarget(target.pathname) && open.writeConfirmed !== true) {
      this.sendStreamError(socket, open.streamId, "THCTL_INSTANCE_WRITE_CONFIRMATION_REQUIRED", "Interactive instance execution requires --yes.");
      return;
    }
    if (open.kind === "websocket" && isShellTarget(target.pathname)
      && (open.protocols.length !== 1 || open.protocols[0] !== INSTANCE_SHELL_WEBSOCKET_SUBPROTOCOL)) {
      this.sendStreamError(socket, open.streamId, "INSTANCE_SHELL_PROTOCOL_ERROR", "Instance shell subprotocol is required.");
      return;
    }
    const stream: LogicalStream = {
      streamId: open.streamId,
      controlPlaneId: this.service.proxyPrivateStore.controlPlaneId(),
      kind: open.kind,
      path: target.path,
      ...(open.kind === "http" ? { method: open.method } : {}),
      headers: open.headers,
      ...(open.writeConfirmed === undefined ? {} : { writeConfirmed: open.writeConfirmed }),
      abort: new AbortController(),
      bodyChunks: [],
      bodyBytes: 0,
      incomingChunks: [],
      incomingBytes: 0,
      incomingBinary: false,
      paused: false,
      outbound: [],
      outboundBytes: 0,
      startedAt: this.now(),
    };
    streams.set(open.streamId, stream);
    stream.ready = (async () => {
      const binding = this.approvals.get(state.instanceId);
      if (!binding) throw channelError("THCTL_CONNECTION_AUTHORIZATION_REQUIRED", "The Control Plane connection is not authorized.");
      const actor = await this.currentActor(binding);
      await this.requireAuthorizedInstance(state.instanceId, actor);
      stream.actor = actor;
      if (!this.streams.get(state.instanceId)?.has(open.streamId)) return;
      if (open.kind === "websocket") {
        if (!this.executeWebSocket) throw channelError("THCTL_STREAM_UNSUPPORTED", "The Control Plane does not support managed WebSocket streams.");
        this.sendStreamControl(socket, {
          type: "stream-opened",
          streamId: open.streamId,
          kind: "websocket",
          protocols: open.protocols,
        });
        const logical = new LogicalWebSocket(
          open.streamId,
          (streamId, data, binary) => this.sendLogicalStreamPayload(state, stream, streamId, data, binary),
          (streamId, code, reason) => {
            this.sendStreamControl(socket, { type: "stream-close", streamId, code, reason });
            this.finishStream(state, stream);
          },
        );
        stream.socket = logical;
        void Promise.resolve(this.executeWebSocket(actor, { path: target.path, headers: open.headers, protocols: open.protocols }, logical)).catch((error) => {
          this.failStream(state, stream, errorCode(error, "THCTL_INSTANCE_WEBSOCKET_FAILED"), errorMessage(error));
        });
      }
    })().catch((error) => {
      this.failStream(state, stream, errorCode(error, "THCTL_INSTANCE_STREAM_AUTH_FAILED"), errorMessage(error));
    });
    if (open.kind === "http") return;
  }

  private async finishHttpRequest(state: ChannelState, socket: PrivateSocket, stream: LogicalStream) {
    if (stream.paused) return;
    const streams = this.streams.get(state.instanceId);
    if (!streams?.has(stream.streamId)) return;
    try {
      await stream.ready;
      const actor = stream.actor;
      if (!actor) throw channelError("THCTL_CONNECTION_AUTHORIZATION_REQUIRED", "The managed thctl stream is not authorized.");
      const body = stream.bodyChunks.length
        ? Buffer.concat(stream.bodyChunks.map((part) => Buffer.from(part.buffer, part.byteOffset, part.byteLength)))
        : undefined;
      const response = await this.executeHttp(actor, {
        instanceId: state.instanceId,
        method: stream.method!,
        path: stream.path,
        headers: stream.headers,
        ...(body && body.byteLength ? { body } : {}),
      }, stream.abort?.signal);
      if (!streams.has(stream.streamId)) return;
      this.sendStreamControl(socket, {
        type: "stream-opened",
        streamId: stream.streamId,
        kind: "http",
        status: response.status,
        headers: response.headers,
      });
      this.sendStreamBody(socket, stream.streamId, response.body);
      this.sendStreamControl(socket, { type: "stream-end", streamId: stream.streamId });
      this.finishStream(state, stream);
      this.logger?.info?.({
        instanceId: state.instanceId,
        controlPlaneId: stream.controlPlaneId,
        actorUserId: actor.userId,
        streamId: stream.streamId,
        method: stream.method,
        path: stream.path,
        status: response.status,
      }, "managed thctl stream completed");
      try {
        await this.audit?.({
          instanceId: state.instanceId,
          controlPlaneId: stream.controlPlaneId,
          approverUserId: actor.userId,
          requestId: String(stream.streamId),
          streamId: stream.streamId,
          kind: "http",
          method: stream.method!,
          path: stream.path,
          ok: response.status < 400,
          status: response.status,
        });
      } catch (error) {
        this.logger?.warn?.({ instanceId: state.instanceId, streamId: stream.streamId, error }, "managed thctl audit unavailable");
      }
    } catch (error) {
      this.failStream(state, stream, errorCode(error, "THCTL_INSTANCE_HTTP_FAILED"), errorMessage(error));
    }
  }

  private sendStreamBody(socket: PrivateSocket, streamId: number, body: Uint8Array) {
    const payload = body.byteLength ? Buffer.from(body.buffer, body.byteOffset, body.byteLength) : Buffer.alloc(0);
    if (!payload.byteLength) return;
    this.sendStreamPayload(socket, streamId, payload, true);
  }

  private sendLogicalStreamPayload(state: ChannelState, stream: LogicalStream, streamId: number, payload: Uint8Array, binary: boolean) {
    if (payload.byteLength > THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES) {
      this.failStream(state, stream, "THCTL_INSTANCE_MESSAGE_TOO_LARGE", "The managed thctl WebSocket message is too large.");
      return;
    }
    if (!stream.paused) {
      const socket = this.states.get(state.instanceId)?.socket;
      if (socket) this.sendStreamPayload(socket, streamId, payload, binary);
      return;
    }
    if (stream.outboundBytes + payload.byteLength > THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES) {
      this.failStream(state, stream, "THCTL_INSTANCE_BACKPRESSURE_LIMIT", "The managed thctl WebSocket stream exceeded its queued output limit.");
      return;
    }
    stream.outbound.push({ data: payload, binary });
    stream.outboundBytes += payload.byteLength;
  }

  private flushLogicalStream(state: ChannelState, stream: LogicalStream) {
    if (stream.paused || !this.streams.get(state.instanceId)?.has(stream.streamId)) return;
    const socket = this.states.get(state.instanceId)?.socket;
    if (!socket) return;
    for (const frame of stream.outbound.splice(0)) {
      this.sendStreamPayload(socket, stream.streamId, frame.data, frame.binary);
    }
    stream.outboundBytes = 0;
  }

  private sendStreamPayload(socket: PrivateSocket, streamId: number, payload: Uint8Array, binary: boolean) {
    const chunks = streamChunks(payload);
    const parts = chunks.length
      ? chunks.map((data, index) => ({ data, more: index < chunks.length - 1 }))
      : [{ data: payload, more: false }];
    for (const part of parts) {
      socket.toInstanceBinary(encodeThctlInstanceStreamDataFrame({ streamId, data: part.data, binary, more: part.more }));
    }
  }

  private sendStreamControl(socket: PrivateSocket, frame: unknown) {
    socket.toInstance(frame);
  }

  private sendStreamError(socket: PrivateSocket, streamId: number, code: string, message: string, details?: unknown) {
    socket.toInstance({ type: "stream-error", streamId, error: { code, message, ...(details === undefined ? {} : { details }) } });
  }

  private failStream(state: ChannelState, stream: LogicalStream, code: string, message: string, details?: unknown) {
    const socket = this.states.get(state.instanceId)?.socket;
    if (socket) this.sendStreamError(socket, stream.streamId, code, message, details);
    stream.abort?.abort();
    this.finishStream(state, stream);
    stream.socket?.fail(1011, message);
  }

  private finishStream(state: ChannelState, stream: LogicalStream) {
    const streams = this.streams.get(state.instanceId);
    if (!streams || streams.get(stream.streamId) !== stream) return;
    streams.delete(stream.streamId);
    stream.abort?.abort();
    if (streams.size === 0) this.streams.delete(state.instanceId);
  }

  private failAllStreams(state: ChannelState, message: string) {
    const streams = this.streams.get(state.instanceId);
    if (!streams) return;
    this.streams.delete(state.instanceId);
    for (const stream of streams.values()) {
      stream.abort?.abort();
      stream.socket?.fail(1011, message);
    }
  }

  private scheduleReconnect(state: ChannelState) {
    if (!state.active || state.reconnectTimer) return;
    state.attempts += 1;
    const delay = Math.min(30_000, 500 * 2 ** Math.min(6, state.attempts - 1));
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = undefined;
      this.connect(state);
    }, delay);
    state.reconnectTimer.unref?.();
  }

  private stop(state: ChannelState) {
    state.active = false;
    if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
    if (state.handshakeTimer) clearTimeout(state.handshakeTimer);
    state.reconnectTimer = undefined;
    state.handshakeTimer = undefined;
    state.socket?.close(1008, "The instance connection authorization is no longer valid.");
  }

  private async invalidateApproval(instanceId: string, error: unknown, revokeInstanceAuthorization = false) {
    const binding = this.approvals.get(instanceId);
    this.approvals.delete(instanceId);
    const state = this.states.get(instanceId);
    if (state) {
      this.stop(state);
      this.states.delete(instanceId);
    }
    try {
      await this.approvalStore.delete(instanceId);
    } catch (storeError) {
      this.logger?.warn?.({ instanceId, error: storeError }, "managed thctl instance approval could not be removed");
    }
    if (!revokeInstanceAuthorization || !binding) return;
    try {
      const headers = {
        [THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER]: this.service.proxyPrivateStore.controlPlaneId(),
        [THCTL_INSTANCE_CONNECTIONS_USER_HEADER]: binding.userId,
      };
      const snapshot = ThctlInstanceConnectionSnapshotSchema.parse(
        await this.service.thctlInstanceConnectionsRequest(instanceId, THCTL_INSTANCE_CONNECTIONS_SNAPSHOT_PATH, {
          method: "GET",
          headers,
        }),
      );
      const authorization = snapshot.connections.find(
        (connection) => connection.controlPlaneId === this.service.proxyPrivateStore.controlPlaneId(),
      );
      if (!authorization) return;
      await this.service.thctlInstanceConnectionsRequest(
        instanceId,
        thctlInstanceConnectionRevokePath(authorization.controlPlaneId),
        {
          method: "DELETE",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({
            expectedGeneration: snapshot.generation,
            expectedAuthorizationRevision: authorization.authorizationRevision,
          }),
        },
      );
    } catch (revokeError) {
      this.logger?.warn?.({ instanceId, error: revokeError }, "managed thctl instance authorization could not be removed");
    }
  }

  private controlPlaneDisplayName() {
    try {
      return new URL(this.service.getSettings().publicBaseUrl || "http://Control%20Plane").hostname;
    } catch {
      return "TaskHandoff Control Plane";
    }
  }
}

export { THCTL_INSTANCE_CONTROL_CHANNEL_PATH, THCTL_INSTANCE_CONTROL_CHANNEL_SUBPROTOCOL };

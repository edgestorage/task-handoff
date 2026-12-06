import { instanceEndpointAccess } from "@task-handoff/core/core/instance-endpoint-access";
import type { FastifyInstance } from "fastify";
import WebSocket from "ws";
import { bridgeWebSockets } from "@task-handoff/protocol/websocket-bridge";
import { THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES, ThctlInstanceWebSocketAttachmentIdSchema } from "@task-handoff/protocol/internal/thctl-instance-cli";
import {
  THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER,
  THCTL_INSTANCE_CONNECTIONS_PATH,
  THCTL_INSTANCE_CONNECTIONS_PRIVATE_CHANNEL_PATH,
  THCTL_INSTANCE_CONNECTIONS_USER_HEADER,
  THCTL_INSTANCE_CONNECTIONS_WEBSOCKET_SUBPROTOCOL,
} from "@task-handoff/protocol/thctl-instance-connections";
import { ProxyRequestSchema } from "../schemas.ts";
import { proxyRequestBody, proxyWebSocketProtocols } from "../instance-proxy-codec.ts";

const CONTROL_PLANE_HEADER = THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER;
const USER_HEADER = THCTL_INSTANCE_CONNECTIONS_USER_HEADER;
const HTTP_FORWARD_HEADERS = new Set(["content-type", "accept"]);
const EARLY_CLIENT_FRAME_LIMIT = 16;
const EARLY_CLIENT_FRAME_MAX_BYTES = 256 * 1024;
const EARLY_CLIENT_FRAME_TOTAL_MAX_BYTES = 1024 * 1024;

type Options = {
  instanceBase(id: string): string | Promise<string>;
  instanceCredential(id: string): string;
  fetchImpl?: typeof fetch;
  webSocketFactory?: (
    url: URL,
    protocols: string | string[] | undefined,
    options: { perMessageDeflate: boolean; maxPayload: number; headers: Record<string, string> },
  ) => WebSocket;
  diagnostic?: (data: Record<string, unknown>, message: string) => void;
  /** Canonical local Control Plane identity for HMAC-backed callers. `undefined`
   * means the request was accepted through the local loopback/socket path. */
  controlPlaneIdForRequest?: (request: unknown) => string | undefined;
};

function headerValue(headers: Record<string, string | string[] | undefined>, name: string) {
  const value = headers[name];
  return (Array.isArray(value) ? value[0] : value)?.trim();
}

export function thctlInstanceConnectionIdentityHeaders(
  headers: Record<string, string | string[] | undefined>,
  expectedControlPlaneId?: string,
) {
  const controlPlaneId = headerValue(headers, CONTROL_PLANE_HEADER);
  const userId = headerValue(headers, USER_HEADER);
  if (!controlPlaneId || !userId || controlPlaneId.length > 240 || userId.length > 240) {
    throw Object.assign(new Error("Verified Control Plane identity headers are required for managed thctl connections."), {
      code: "THCTL_CONNECTION_IDENTITY_MISSING",
      statusCode: 403,
    });
  }
  if (expectedControlPlaneId && controlPlaneId !== expectedControlPlaneId) {
    throw Object.assign(new Error("The Control Plane identity does not match the authenticated pairing."), {
      code: "THCTL_CONNECTION_CONTROL_PLANE_MISMATCH",
      statusCode: 403,
    });
  }
  return {
    [CONTROL_PLANE_HEADER]: controlPlaneId,
    [USER_HEADER]: userId,
  };
}

function allowedHttpPath(path: string) {
  return path === THCTL_INSTANCE_CONNECTIONS_PATH || path.startsWith(`${THCTL_INSTANCE_CONNECTIONS_PATH}/`);
}

function normalizedPath(path: string) {
  return path.startsWith("/") ? path : `/${path}`;
}

function forwardedHttpHeaders(headers: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(headers)
      .map(([key, value]) => [key.toLowerCase(), value] as const)
      .filter(([key]) => HTTP_FORWARD_HEADERS.has(key)),
  );
}

function websocketFrameBytes(value: unknown) {
  if (Buffer.isBuffer(value)) return value.byteLength;
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  return Buffer.byteLength(typeof value === "string" ? value : String(value), "utf8");
}

export function registerThctlInstanceConnectionRoutes(app: FastifyInstance, options: Options) {
  const fetchImpl = options.fetchImpl || fetch;
  const createWebSocket = options.webSocketFactory ?? ((url, protocols, socketOptions) => protocols
    ? new WebSocket(url, protocols, socketOptions)
    : new WebSocket(url, socketOptions));

  app.post("/api/node-agent/instances/:id/thctl-instance-connections/http", { bodyLimit: 256 * 1024 }, async (request, reply) => {
    const id = (request.params as { id: string }).id;
    const parsed = ProxyRequestSchema.parse(request.body);
    const path = normalizedPath(parsed.path);
    if (instanceEndpointAccess(path) !== "thctl-instance-private" || !allowedHttpPath(path)) {
      return reply.code(403).send({
        error: { code: "THCTL_CONNECTION_ENDPOINT_FORBIDDEN", message: "The requested thctl connection endpoint is not allowed." },
      });
    }
    let identity: Record<string, string>;
    try {
      identity = thctlInstanceConnectionIdentityHeaders(request.headers, options.controlPlaneIdForRequest?.(request));
    } catch (error) {
      const statusCode = typeof error === "object" && error && "statusCode" in error ? Number(error.statusCode) : 403;
      const code = typeof error === "object" && error && "code" in error ? String(error.code) : "THCTL_CONNECTION_IDENTITY_MISSING";
      return reply.code(statusCode).send({ error: { code, message: error instanceof Error ? error.message : String(error) } });
    }
    const upstreamHeaders = {
      ...forwardedHttpHeaders(parsed.headers),
      authorization: `Bearer ${options.instanceCredential(id)}`,
      ...identity,
    };
    options.diagnostic?.({ instanceId: id, action: "thctl.http", method: parsed.method, path }, "node instance thctl connection proxy requested");
    let response: Response;
    try {
      response = await fetchImpl(`${await options.instanceBase(id)}${path}`, {
        method: parsed.method,
        headers: upstreamHeaders,
        body: proxyRequestBody(parsed),
      });
    } catch (error) {
      return reply.code(502).send({
        error: {
          code: "INSTANCE_PROXY_UPSTREAM_UNREACHABLE",
          message: error instanceof Error ? error.message : "The instance thctl endpoint is not reachable.",
          retryable: true,
        },
      });
    }
    const contentType = response.headers.get("content-type") || "application/json";
    return reply.code(response.status).type(contentType).send(await response.text());
  });

  app.get("/api/node-agent/instances/:id/thctl-instance-connections/ws/*", { websocket: true }, async (socket, request) => {
    const id = (request.params as { id: string }).id;
    const suffix = (request.params as { id: string; "*": string })["*"] || "";
    const queryIndex = request.url.indexOf("?");
    const query = queryIndex >= 0 ? request.url.slice(queryIndex) : "";
    const path = `/${suffix}`;
    if (instanceEndpointAccess(`${path}${query}`) !== "thctl-instance-private" || path !== THCTL_INSTANCE_CONNECTIONS_PRIVATE_CHANNEL_PATH) {
      socket.close(1008, "This thctl connection endpoint is not available through the dedicated transport.");
      return;
    }
    const protocols = proxyWebSocketProtocols(request.headers);
    const attachment = ThctlInstanceWebSocketAttachmentIdSchema.safeParse(new URLSearchParams(query).get("attach")).success;
    if (protocols?.length !== 1 || protocols[0] !== THCTL_INSTANCE_CONNECTIONS_WEBSOCKET_SUBPROTOCOL) {
      socket.close(1002, "The thctl instance channel subprotocol is required.");
      return;
    }
    let identity: Record<string, string>;
    try {
      identity = thctlInstanceConnectionIdentityHeaders(request.headers, options.controlPlaneIdForRequest?.(request));
    } catch {
      socket.close(1008, "Verified Control Plane identity headers are required.");
      return;
    }
    const earlyFrames: Array<{ data: unknown; isBinary: boolean }> = [];
    let earlyBytes = 0;
    let captureEarly = true;
    const capture = (data: unknown, isBinary = false) => {
      if (!captureEarly) return;
      const bytes = websocketFrameBytes(data);
      if (earlyFrames.length >= EARLY_CLIENT_FRAME_LIMIT || earlyBytes + bytes > EARLY_CLIENT_FRAME_TOTAL_MAX_BYTES || bytes > EARLY_CLIENT_FRAME_MAX_BYTES) {
        captureEarly = false;
        socket.close(1013, "The thctl connection pending frame limit was exceeded.");
        return;
      }
      earlyBytes += bytes;
      earlyFrames.push({ data, isBinary: Boolean(isBinary) });
    };
    socket.on("message", capture);
    let upstream: WebSocket | undefined;
    try {
      const base = await options.instanceBase(id);
      const upstreamUrl = new URL(`${path}${query}`, `${base}/`);
      upstreamUrl.protocol = upstreamUrl.protocol === "https:" ? "wss:" : "ws:";
      upstream = createWebSocket(upstreamUrl, protocols, {
        perMessageDeflate: false,
        maxPayload: attachment ? THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES : 256 * 1024,
        headers: {
          authorization: `Bearer ${options.instanceCredential(id)}`,
          ...identity,
        },
      });
      captureEarly = false;
      socket.off("message", capture);
      if (socket.readyState !== WebSocket.OPEN) {
        upstream.close();
        return;
      }
      bridgeWebSockets(socket as never, upstream, {
        upstreamOpenTimeoutMs: 10_000,
        initialClientFrames: earlyFrames.splice(0),
        ...(attachment ? { maxTotalBytes: Number.POSITIVE_INFINITY, awaitWrites: true } : {}),
      });
    } catch (error) {
      captureEarly = false;
      socket.off("message", capture);
      upstream?.close();
      options.diagnostic?.({ instanceId: id, path, error: error instanceof Error ? error.message : String(error) }, "node instance thctl websocket unavailable");
      socket.close(1011, "The instance thctl endpoint is not reachable.");
    }
  });
}

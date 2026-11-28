import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER,
  THCTL_INSTANCE_CONNECTIONS_CONNECT_PATH,
  THCTL_INSTANCE_CONNECTIONS_DEFAULT_PATH,
  THCTL_INSTANCE_CONNECTIONS_PATH,
  THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
  THCTL_INSTANCE_CONNECTIONS_SNAPSHOT_PATH,
  THCTL_INSTANCE_CONNECTIONS_USER_HEADER,
  ThctlInstanceConnectionDecisionSchema,
  ThctlInstanceConnectionConnectAuthorizeSchema,
  ThctlInstanceConnectionDefaultSchema,
  ThctlInstanceConnectionRevokeSchema,
} from "@task-handoff/protocol/thctl-instance-connections";
import {
  THCTL_INSTANCE_BROKER_HTTP_PATH,
  THCTL_INSTANCE_BROKER_WEBSOCKET_PATH,
  THCTL_INSTANCE_CLI_WEBSOCKET_PATH,
  ThctlInstanceControlHelloSchema,
  ThctlInstanceBrokerHttpRequestSchema,
  ThctlInstanceBrokerWebSocketQuerySchema,
  ThctlInstanceStreamControlFrameSchema,
  ThctlInstanceWebSocketAttachmentIdSchema,
  serializeThctlInstanceStreamTransportCapabilities,
} from "@task-handoff/protocol/internal/thctl-instance-cli";
import {
  ThctlInstanceConnectionError,
  type ThctlConnectionChannelSocket,
  type ThctlInstanceConnectionService,
} from "./thctl-instance-connection-service.ts";
import type { ThctlInstanceHttpBroker } from "./thctl-instance-http-broker.ts";

const PUBLIC_ROUTE = { config: { taskHandoffAuth: "public" as const } };
const HELLO_TIMEOUT_MS = 10_000;

type RegisterThctlInstanceConnectionRoutesOptions = {
  app: FastifyInstance;
  service: ThctlInstanceConnectionService;
  broker?: ThctlInstanceHttpBroker;
  registrationToken?: string;
};

type ThctlProxyContext = { controlPlaneId: string; userId: string };

function sameToken(actual: string | undefined, expected: string) {
  if (!actual) return false;
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && crypto.timingSafeEqual(actualBytes, expectedBytes);
}

function bearerToken(request: FastifyRequest) {
  return request.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
}

function headerValue(request: FastifyRequest, name: string) {
  const value = request.headers[name];
  return (Array.isArray(value) ? value[0] : value)?.trim();
}

export function thctlInstanceConnectionProxyContext(
  request: FastifyRequest,
  registrationToken: string | undefined,
): ThctlProxyContext {
  const expected = registrationToken?.trim();
  if (!expected) {
    throw new ThctlInstanceConnectionError(
      "THCTL_CONNECTION_UNAVAILABLE",
      "Instance connections require a managed instance registration token.",
      503,
    );
  }
  if (!sameToken(bearerToken(request), expected)) {
    throw new ThctlInstanceConnectionError(
      "THCTL_CONNECTION_IDENTITY_REQUIRED",
      "The managed instance proxy credential is required.",
      403,
    );
  }
  const controlPlaneId = headerValue(request, THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER);
  const userId = headerValue(request, THCTL_INSTANCE_CONNECTIONS_USER_HEADER);
  if (!controlPlaneId || !userId || controlPlaneId.length > 240 || userId.length > 240) {
    throw new ThctlInstanceConnectionError(
      "THCTL_CONNECTION_IDENTITY_REQUIRED",
      "The verified Control Plane context is required.",
      403,
    );
  }
  return { controlPlaneId, userId };
}

function sendError(reply: FastifyReply, error: unknown) {
  if (error instanceof ThctlInstanceConnectionError) {
    return reply.code(error.statusCode).send({
      error: { code: error.code, message: error.message, details: error.details },
    });
  }
  return reply.code(500).send({
    error: {
      code: "THCTL_CONNECTION_FAILED",
      message: error instanceof Error ? error.message : String(error),
    },
  });
}

function sendSocketJson(socket: ThctlConnectionChannelSocket, value: unknown) {
  try {
    if (socket.readyState !== undefined && socket.readyState !== 1) return;
    socket.send(JSON.stringify(value));
  } catch {
    // A closed consumer is an event loss, not state loss; it reconnects to the snapshot.
  }
}

export function registerThctlInstanceConnectionRoutes(options: RegisterThctlInstanceConnectionRoutesOptions) {
  const { app, service, broker, registrationToken } = options;

  app.get(THCTL_INSTANCE_CONNECTIONS_SNAPSHOT_PATH, PUBLIC_ROUTE, async (request, reply) => {
    try {
      const context = thctlInstanceConnectionProxyContext(request, registrationToken);
      return { data: service.snapshotFor(context.controlPlaneId) };
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<{ Params: { requestRef: string } }>(
    `${THCTL_INSTANCE_CONNECTIONS_PATH}/requests/:requestRef/decision`,
    { ...PUBLIC_ROUTE, bodyLimit: 16 * 1024 },
    async (request, reply) => {
      try {
        const context = thctlInstanceConnectionProxyContext(request, registrationToken);
        const decision = ThctlInstanceConnectionDecisionSchema.parse(request.body ?? {});
        return { data: service.decide(context.controlPlaneId, context.controlPlaneId, request.params.requestRef, decision) };
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.delete<{ Params: { controlPlaneId: string }; Querystring: Record<string, string | undefined> }>(
    `${THCTL_INSTANCE_CONNECTIONS_PATH}/connections/:controlPlaneId`,
    { ...PUBLIC_ROUTE, bodyLimit: 16 * 1024 },
    async (request, reply) => {
      try {
        const context = thctlInstanceConnectionProxyContext(request, registrationToken);
        if (request.params.controlPlaneId !== context.controlPlaneId) {
          throw new ThctlInstanceConnectionError(
            "THCTL_CONNECTION_AUTHORIZATION_REQUIRED",
            "A Control Plane can only revoke its own instance connection authorization.",
            403,
          );
        }
        const body = request.body && typeof request.body === "object" && !Array.isArray(request.body)
          ? request.body as Record<string, unknown>
          : undefined;
        const expectedGeneration = typeof body?.expectedGeneration === "string"
          ? body.expectedGeneration
          : request.query.expectedGeneration;
        const expectedRevisionText = body?.expectedAuthorizationRevision ?? request.query.expectedAuthorizationRevision;
        const expectedAuthorizationRevision = typeof expectedRevisionText === "string"
          ? Number(expectedRevisionText)
          : expectedRevisionText;
        const revocation = ThctlInstanceConnectionRevokeSchema.parse({
          expectedGeneration,
          expectedAuthorizationRevision,
        });
        return { data: service.revoke(context.controlPlaneId, revocation) };
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.put(
    THCTL_INSTANCE_CONNECTIONS_DEFAULT_PATH,
    { ...PUBLIC_ROUTE, bodyLimit: 16 * 1024 },
    async (request, reply) => {
      try {
        const context = thctlInstanceConnectionProxyContext(request, registrationToken);
        const selection = ThctlInstanceConnectionDefaultSchema.parse(request.body ?? {});
        return { data: service.setDefault(context.controlPlaneId, selection) };
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.put(
    THCTL_INSTANCE_CONNECTIONS_CONNECT_PATH,
    { ...PUBLIC_ROUTE, bodyLimit: 16 * 1024 },
    async (request, reply) => {
      try {
        const context = thctlInstanceConnectionProxyContext(request, registrationToken);
        const connect = ThctlInstanceConnectionConnectAuthorizeSchema.parse(request.body ?? {});
        return { data: service.connect(context.controlPlaneId, connect.displayName, connect) };
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.post(THCTL_INSTANCE_BROKER_HTTP_PATH, { ...PUBLIC_ROUTE, bodyLimit: 32 * 1024 * 1024 }, async (request, reply) => {
    try {
      if (!broker) {
        throw new ThctlInstanceConnectionError(
          "THCTL_INSTANCE_CLI_UNAVAILABLE",
          "Managed thctl commands are not available in this instance build.",
          409,
        );
      }
      const credential = bearerToken(request)?.trim();
      if (!credential) {
        throw new ThctlInstanceConnectionError(
          "THCTL_INSTANCE_CREDENTIAL_INVALID",
          "The managed thctl instance credential is required.",
          403,
        );
      }
      const input = ThctlInstanceBrokerHttpRequestSchema.parse(request.body ?? {});
      const abort = new AbortController();
      const onClose = () => abort.abort();
      request.raw.once("aborted", onClose);
      try {
        const response = await broker.forwardHttp(credential, input, abort.signal);
        const headers = Object.fromEntries(Object.entries(response.headers).filter((entry): entry is [string, string] => (
          typeof entry[1] === "string"
          && !["connection", "content-length", "keep-alive", "transfer-encoding", "upgrade"].includes(entry[0].toLowerCase())
        )));
        reply.code(response.status).headers(headers);
        return reply.send(Buffer.from(response.bodyBase64, "base64"));
      } finally {
        request.raw.off("aborted", onClose);
      }
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.get(THCTL_INSTANCE_BROKER_WEBSOCKET_PATH, { websocket: true, ...PUBLIC_ROUTE }, (socket, request) => {
    try {
      if (!broker) {
        throw new ThctlInstanceConnectionError(
          "THCTL_INSTANCE_CLI_UNAVAILABLE",
          "Managed thctl WebSocket commands are not available in this instance.",
          503,
        );
      }
      const credential = bearerToken(request);
      if (!credential) {
        throw new ThctlInstanceConnectionError(
          "THCTL_INSTANCE_CREDENTIAL_REQUIRED",
          "The managed thctl instance credential is required.",
          403,
        );
      }
      broker.authenticate(credential);
      const query = ThctlInstanceBrokerWebSocketQuerySchema.parse({
        path: typeof request.query === "object" && request.query && "path" in request.query ? request.query.path : undefined,
        controlPlaneId: typeof request.query === "object" && request.query && "controlPlaneId" in request.query ? request.query.controlPlaneId : undefined,
        writeConfirmed: typeof request.query === "object" && request.query && "writeConfirmed" in request.query ? request.query.writeConfirmed : undefined,
      });
      const protocols = String(request.headers["sec-websocket-protocol"] || "")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
      broker.openLocalWebSocket(credential, socket as never, {
        path: query.path,
        protocols,
        ...(query.controlPlaneId ? { controlPlaneId: query.controlPlaneId } : {}),
        ...(query.writeConfirmed === "1" ? { writeConfirmed: true } : {}),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0, 123) : "Managed thctl WebSocket rejected.";
      try { socket.close(1008, reason); } catch { /* Already closed. */ }
    }
  });

  app.get(THCTL_INSTANCE_CLI_WEBSOCKET_PATH, { websocket: true, ...PUBLIC_ROUTE }, (socket, request) => {
    let attachedControlPlaneId: string | undefined;
    let unsubscribe: (() => void) | undefined;
    let helloTimer: ReturnType<typeof setTimeout> | undefined;
    let detached = false;
    const channel = socket as unknown as ThctlConnectionChannelSocket;
    let context: ThctlProxyContext;
    try {
      context = thctlInstanceConnectionProxyContext(request, registrationToken);
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0, 123) : "Instance connection authorization failed.";
      try { socket.close(1008, reason); } catch { /* Already closed. */ }
      return;
    }
    if (request.query && typeof request.query === "object" && "attach" in request.query) {
      const id = ThctlInstanceWebSocketAttachmentIdSchema.safeParse(request.query.attach);
      if (!id.success || !broker?.attachWebSocket(context.controlPlaneId, id.data, socket)) {
        socket.close(1008, "Unknown or expired thctl WebSocket attachment.");
      }
      return;
    }
    const detach = (code?: unknown) => {
      if (detached) return;
      detached = true;
      if (helloTimer) clearTimeout(helloTimer);
      unsubscribe?.();
      if (!attachedControlPlaneId) return;
      const controlPlaneId = attachedControlPlaneId;
      const current = service.authorizedConnections().find((entry) => entry.controlPlaneId === controlPlaneId);
      const wasCurrent = !current || current.socket === channel || !current.socket;
      service.detachChannel(controlPlaneId, channel);
      if (wasCurrent) broker?.channelClosed(controlPlaneId, code === 1008 || !current ? 1008 : 1011);
    };
    socket.on("close", detach);
    socket.on("error", detach);
    socket.on("message", (raw, isBinary) => {
      void (async () => {
        const rawBytes = Buffer.isBuffer(raw)
          ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
          : ArrayBuffer.isView(raw)
            ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
            : raw instanceof ArrayBuffer
              ? new Uint8Array(raw)
              : undefined;
        if (rawBytes && (isBinary || (rawBytes.byteLength > 0 && rawBytes[0] === 0xb2))) {
          if (attachedControlPlaneId) broker?.receiveDataFrame(attachedControlPlaneId, rawBytes);
          return;
        }
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(String(raw)) as Record<string, unknown>;
        } catch {
          sendSocketJson(channel, { type: "error", code: "THCTL_CONNECTION_FRAME_INVALID", message: "The channel frame is not valid JSON." });
          return;
        }
        if (message.type === "hello") {
          if (attachedControlPlaneId) {
            sendSocketJson(channel, { type: "error", code: "THCTL_CONNECTION_ALREADY_READY", message: "The channel handshake was already completed." });
            return;
          }
          const hello = ThctlInstanceControlHelloSchema.safeParse(message);
          if (!hello.success || hello.data.controlPlaneId !== context.controlPlaneId) {
            try { socket.close(1008, "The channel hello does not match the verified Control Plane identity."); } catch { /* Already closed. */ }
            return;
          }
          try {
            const attached = service.attachChannel(hello.data.controlPlaneId, channel, hello.data.displayName, hello.data.address);
            attachedControlPlaneId = hello.data.controlPlaneId;
            if (helloTimer) clearTimeout(helloTimer);
            helloTimer = undefined;
            sendSocketJson(channel, {
              type: "ready",
              protocolVersion: THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
              instanceId: service.instanceId,
              generation: attached.generation,
              revision: attached.revision,
              streamTransport: serializeThctlInstanceStreamTransportCapabilities(),
            });
            unsubscribe = service.subscribe((change) => sendSocketJson(channel, change));
          } catch (error) {
            const code = error instanceof ThctlInstanceConnectionError ? error.code : "THCTL_CONNECTION_FAILED";
            sendSocketJson(channel, { type: "error", code, message: error instanceof Error ? error.message : String(error) });
            try { socket.close(1008, "The Control Plane is not authorized for this instance."); } catch { /* Already closed. */ }
          }
          return;
        }
        const streamFrame = ThctlInstanceStreamControlFrameSchema.safeParse(message);
        if (streamFrame.success) {
          if (!attachedControlPlaneId) {
            sendSocketJson(channel, { type: "error", code: "THCTL_CONNECTION_NOT_READY", message: "The channel handshake has not completed." });
            return;
          }
          broker?.receiveControlFrame(attachedControlPlaneId, streamFrame.data);
          return;
        }
        sendSocketJson(channel, { type: "error", code: "THCTL_CONNECTION_FRAME_INVALID", message: `Unsupported channel frame type: ${String(message.type)}` });
      })();
    });
    helloTimer = setTimeout(() => {
      try { socket.close(1008, "The instance connection hello timed out."); } catch { /* Already closed. */ }
    }, HELLO_TIMEOUT_MS);
    helloTimer.unref?.();
  });
}

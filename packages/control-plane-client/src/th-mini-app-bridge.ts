import { z } from "zod";
import {
  TH_MINI_APP_BRIDGE_HANDSHAKE_CHANNEL,
  TH_MINI_APP_BRIDGE_HANDSHAKE_VERSION,
  TH_MINI_APP_SDK_CHANNEL,
  TH_MINI_APP_SDK_CHANNEL_VERSION,
  ThMiniAppSdkRequestSchema,
  ThMiniAppSdkResponseSchema,
  createThMiniAppBridgePortBootstrapScript,
  createThMiniAppWebViewBootstrapScript,
  createThMiniAppWebViewResponseScript,
  type ThMiniAppBackendStatus,
  type ThMiniAppError,
  type ThMiniAppSdkRequest,
  type ThMiniAppSdkResponse,
} from "@task-handoff/th-mini-app-protocol";

export {
  createThMiniAppBridgePortBootstrapScript,
  createThMiniAppWebViewBootstrapScript,
  createThMiniAppWebViewResponseScript,
};
import {
  ThMiniAppBridgeCancelInputSchema,
  ThMiniAppBridgeInvokeInputSchema,
  type ThMiniAppBridgeCapabilities,
} from "@task-handoff/protocol/th-mini-apps";
import type { ControlPlaneThMiniAppsApi } from "./th-mini-apps.ts";

/** SDK wire contract carried by the App-owned MessagePort or native WebView. */
export const TH_MINI_APP_BRIDGE_RPC_CHANNEL = TH_MINI_APP_SDK_CHANNEL;
export const TH_MINI_APP_BRIDGE_RPC_VERSION = TH_MINI_APP_SDK_CHANNEL_VERSION;
export { TH_MINI_APP_BRIDGE_HANDSHAKE_CHANNEL, TH_MINI_APP_BRIDGE_HANDSHAKE_VERSION };

export const ThMiniAppBridgeHandshakeSchema = z
  .object({
    channel: z.literal(TH_MINI_APP_BRIDGE_HANDSHAKE_CHANNEL),
    version: z.literal(TH_MINI_APP_BRIDGE_HANDSHAKE_VERSION),
    type: z.literal("hello"),
    nonce: z.string().min(32).max(200),
  })
  .strict();
export type ThMiniAppBridgeHandshake = z.infer<typeof ThMiniAppBridgeHandshakeSchema>;

/** Native WebView envelope. The App sees the SDK message, never the Bridge ID. */
export const ThMiniAppWebViewBridgeRequestSchema = z
  .object({
    token: z.string().min(16).max(200),
    request: ThMiniAppSdkRequestSchema,
  })
  .strict();
export type ThMiniAppWebViewBridgeRequest = z.infer<typeof ThMiniAppWebViewBridgeRequestSchema>;

type ThMiniAppBridgeSdkApi = Pick<ControlPlaneThMiniAppsApi, "invokeBridge" | "cancelBridge" | "catalogBridge">;

type ThMiniAppBridgeHostOptions = {
  instanceId: string;
  appId: string;
  sessionId: string;
  capabilities: ThMiniAppBridgeCapabilities;
  api: ThMiniAppBridgeSdkApi;
};

function errorResponse(requestId: string, error: ThMiniAppError): ThMiniAppSdkResponse {
  return ThMiniAppSdkResponseSchema.parse({
    channel: TH_MINI_APP_SDK_CHANNEL,
    version: TH_MINI_APP_SDK_CHANNEL_VERSION,
    type: "response",
    requestId,
    ok: false,
    error,
  });
}

function successResponse(requestId: string, result: unknown): ThMiniAppSdkResponse {
  return ThMiniAppSdkResponseSchema.parse({
    channel: TH_MINI_APP_SDK_CHANNEL,
    version: TH_MINI_APP_SDK_CHANNEL_VERSION,
    type: "response",
    requestId,
    ok: true,
    result: result === undefined ? null : result,
  });
}

function bridgeError(code: ThMiniAppError["code"], message: string, path?: string): ThMiniAppError {
  return {
    code,
    message: message.trim().slice(0, 4_000) || "The th-mini-app bridge request failed.",
    retryable: false,
    ...(path === undefined ? {} : { path: path.slice(0, 1_024) }),
  };
}
function publicBridgeError(error: unknown): ThMiniAppError {
  const record = error && typeof error === "object" ? error as { message?: unknown; path?: unknown } : {};
  return bridgeError(
    "bridge_request_failed",
    typeof record.message === "string" ? record.message : "The th-mini-app bridge request failed.",
    typeof record.path === "string" ? record.path : undefined,
  );
}

function capabilityGranted(capabilities: ThMiniAppBridgeCapabilities, request: ThMiniAppSdkRequest) {
  if (request.operation === "backend.invoke") return capabilities.invoke === true;
  if (request.operation === "backend.cancel") return capabilities.cancel === true;
  return capabilities.catalog === true;
}

async function executeThMiniAppBridgeRequest(
  options: ThMiniAppBridgeHostOptions,
  request: ThMiniAppSdkRequest,
): Promise<ThMiniAppSdkResponse> {
  if (!capabilityGranted(options.capabilities, request)) {
    return errorResponse(request.requestId, bridgeError(
      "capability_denied",
      `Bridge operation ${request.operation} is not granted for this view.`,
    ));
  }
  try {
    if (request.operation === "backend.invoke") {
      const input = ThMiniAppBridgeInvokeInputSchema.parse({
        requestId: request.requestId,
        ...request.payload,
      });
      const outcome = await options.api.invokeBridge(options.instanceId, options.appId, options.sessionId, input);
      if ("error" in outcome) return errorResponse(request.requestId, outcome.error);
      return successResponse(request.requestId, outcome.result);
    }
    if (request.operation === "backend.cancel") {
      const input = ThMiniAppBridgeCancelInputSchema.parse(request.payload);
      return successResponse(
        request.requestId,
        await options.api.cancelBridge(options.instanceId, options.appId, options.sessionId, input),
      );
    }
    return successResponse(
      request.requestId,
      await options.api.catalogBridge(options.instanceId, options.appId, options.sessionId),
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return errorResponse(request.requestId, bridgeError(
        "input_invalid",
        error.issues.map((issue) => `${issue.path.join(".") || "request"}: ${issue.message}`).join("; "),
      ));
    }
    return errorResponse(request.requestId, publicBridgeError(error));
  }
}

/** Native WebView hosts authenticate each SDK envelope with a per-load token. */
export function createThMiniAppBridgeHost(options: ThMiniAppBridgeHostOptions & { token: string }) {
  return {
    /** Returns undefined for unrelated, malformed, or unauthenticated messages. */
    async handleMessage(data: unknown): Promise<ThMiniAppSdkResponse | undefined> {
      const parsed = ThMiniAppWebViewBridgeRequestSchema.safeParse(data);
      if (!parsed.success || parsed.data.token !== options.token) return undefined;
      return executeThMiniAppBridgeRequest(options, parsed.data.request);
    },
  };
}

/**
 * Hosts a Bridge channel created by the isolated App document. The transferred
 * port belongs to the document that completed the nonce handshake; navigating
 * the frame destroys that endpoint, so a replacement document cannot receive
 * requests or responses through it.
 */
export function createThMiniAppBridgePortHost(options: ThMiniAppBridgeHostOptions & { handshakeNonce: string }) {
  let port: MessagePort | undefined;
  let closed = false;

  const handlePortMessage = async (currentPort: MessagePort, event: MessageEvent) => {
    if (closed || port !== currentPort) return;
    const parsed = ThMiniAppSdkRequestSchema.safeParse(event.data);
    if (!parsed.success) return;
    const response = await executeThMiniAppBridgeRequest(options, parsed.data);
    if (closed || port !== currentPort) return;
    try {
      currentPort.postMessage(response);
    } catch {
      // The App document may have navigated while the request was in flight.
    }
  };

  return {
    /** Accepts exactly one handshake carrying the per-load nonce and port. */
    acceptHandshake(data: unknown, transferredPort: MessagePort | undefined) {
      if (closed || port || !transferredPort) return false;
      const parsed = ThMiniAppBridgeHandshakeSchema.safeParse(data);
      if (!parsed.success || parsed.data.nonce !== options.handshakeNonce) return false;
      port = transferredPort;
      port.onmessage = (event) => { void handlePortMessage(transferredPort, event); };
      return true;
    },
    close() {
      closed = true;
      const current = port;
      port = undefined;
      if (!current) return;
      current.onmessage = null;
      current.close();
    },
  };
}

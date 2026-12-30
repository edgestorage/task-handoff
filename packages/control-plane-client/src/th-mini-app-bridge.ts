import { z } from "zod";
import {
  TH_MINI_APP_BRIDGE_HANDSHAKE_CHANNEL,
  TH_MINI_APP_BRIDGE_HANDSHAKE_VERSION,
  TH_MINI_APP_SDK_CHANNEL,
  TH_MINI_APP_SDK_CHANNEL_VERSION,
  TH_MINI_APP_AGENT_CHANNEL,
  TH_MINI_APP_AGENT_CHANNEL_VERSION,
  ThMiniAppAgentFrontendResponseSchema,
  ThMiniAppAgentHostCancelMessageSchema,
  ThMiniAppAgentHostInvokeMessageSchema,
  ThMiniAppAgentHostInvokedMessageSchema,
  ThMiniAppSdkRequestSchema,
  ThMiniAppSdkResponseSchema,
  ThMiniAppSessionResultSchema,
  ThMiniAppSessionStateSchema,
  type ThMiniAppSessionMessage,
  type ThMiniAppSessionInput,
  type ThMiniAppSessionState,
  createThMiniAppBridgePortBootstrapScript,
  createThMiniAppStandaloneBootstrapScript,
  createThMiniAppWebViewBootstrapScript,
  createThMiniAppWebViewResponseScript,
  type ThMiniAppBackendStatus,
  type ThMiniAppError,
  type ThMiniAppSdkRequest,
  type ThMiniAppSdkResponse,
  type ThMiniAppAgentFrontendResult,
} from "@task-handoff/th-mini-app-protocol";

export {
  createThMiniAppBridgePortBootstrapScript,
  createThMiniAppStandaloneBootstrapScript,
  createThMiniAppWebViewBootstrapScript,
  createThMiniAppWebViewResponseScript,
};
import {
  ThMiniAppBridgeCancelInputSchema,
  ThMiniAppBridgeInvokeInputSchema,
  type ThMiniAppBridgeCapabilities,
} from "@task-handoff/protocol/th-mini-apps";
import type { ControlPlaneThMiniAppsApi } from "./th-mini-apps.ts";
import type { ControlPlaneAiSessionSummary } from "./ai-sessions.ts";
import type { ComposerInputEdit } from "./th-mini-app-input.ts";

export type ThMiniAppSessionHost = {
  id: string;
  current(): ControlPlaneAiSessionSummary | undefined;
  subscribe(listener: () => void): () => void;
  confirm(input: ThMiniAppSessionMessage, signal: AbortSignal): Promise<boolean>;
  send(input: ThMiniAppSessionMessage): Promise<unknown>;
  setInput?(edit: ComposerInputEdit): boolean | Promise<boolean>;
};

function sessionState(host: ThMiniAppSessionHost): ThMiniAppSessionState | undefined {
  const session = host.current();
  if (!session || session.id !== host.id) return;
  const canSend = session.actions?.send === true;
  return ThMiniAppSessionStateSchema.parse({
    id: session.id, title: session.title ?? "", agent: session.agent,
    status: session.status, phase: session.phase, queueCount: session.queue.items.length,
    canSend, canSteer: canSend && session.status === "running", canInterrupt: session.actions?.interrupt === true,
  });
}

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
  });
export type ThMiniAppBridgeHandshake = z.infer<typeof ThMiniAppBridgeHandshakeSchema>;

/** Native WebView envelope. The App sees the SDK message, never the Bridge ID. */
export const ThMiniAppWebViewBridgeRequestSchema = z
  .object({
    token: z.string().min(16).max(200),
    request: ThMiniAppSdkRequestSchema,
  });
export type ThMiniAppWebViewBridgeRequest = z.infer<typeof ThMiniAppWebViewBridgeRequestSchema>;

type ThMiniAppBridgeSdkApi = Pick<ControlPlaneThMiniAppsApi, "invokeBridge" | "cancelBridge" | "catalogBridge">;

type ThMiniAppBridgeHostOptions = {
  instanceId: string;
  appId: string;
  appName?: string;
  sessionId: string;
  capabilities: ThMiniAppBridgeCapabilities;
  hostPermissions?: readonly string[];
  expiresAt?: string;
  aiSession?: ThMiniAppSessionHost;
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
  return request.operation === "backend.catalog" && capabilities.catalog === true;
}

function createSessionChannel(options: ThMiniAppBridgeHostOptions) {
  const host = options.aiSession;
  const permissions = new Set(options.hostPermissions);
  const controller = new AbortController();
  const expiresAt = options.expiresAt === undefined ? Infinity : Date.parse(options.expiresAt);
  const active = () => !controller.signal.aborted && Date.now() < expiresAt;
  let unsubscribe: (() => void) | undefined;
  let sending = false;
  return {
    watch(post: (state: ThMiniAppSessionState) => void) {
      if (!host || !active() || !permissions.has("session.read")) return;
      let previous = JSON.stringify(sessionState(host));
      unsubscribe = host.subscribe(() => {
        if (!active()) return;
        const state = sessionState(host);
        const key = JSON.stringify(state);
        if (state && previous !== key) post(state);
        previous = key;
      });
    },
    close() {
      controller.abort();
      unsubscribe?.();
    },
    async execute(request: ThMiniAppSdkRequest) {
      if (request.operation !== "session.getState" && request.operation !== "session.sendMessage" && request.operation !== "session.setInput") {
        return executeThMiniAppBridgeRequest(options, request);
      }
      const fail = (code: ThMiniAppError["code"], message: string) => errorResponse(request.requestId, bridgeError(code, message));
      if (!host || !active()) return fail("no_session_context", "No AI session is bound to this view.");
      const reading = request.operation === "session.getState";
      const steering = request.operation === "session.sendMessage" && request.payload.mode === "steer";
      const permission = reading ? "session.read" : request.operation === "session.setInput" ? "session.input" : "session.send";
      if (!permissions.has(permission) || (steering && !permissions.has("session.steer"))) {
        return fail("capability_denied", "The required session permission is not declared.");
      }
      const state = sessionState(host);
      if (!state) return fail("no_session_context", "The bound AI session is unavailable.");
      if (reading) return successResponse(request.requestId, state);
      if (request.operation === "session.setInput") {
        const { text, mode, focus, mentionSelf }: ThMiniAppSessionInput = request.payload;
        if (!host.setInput || (mentionSelf && !options.appName)) return fail("capability_denied", "Input editing is unavailable.");
        try {
          const applied = await host.setInput({ text, mode, focus, app: mentionSelf ? { id: options.appId, name: options.appName! } : undefined });
          if (!applied) return fail("capability_denied", "The bound input is not editable.");
          return successResponse(request.requestId, null);
        } catch {
          return fail("bridge_request_failed", "The input could not be edited.");
        }
      }
      if (sending || !state.canSend || (steering && !state.canSteer)) return fail("capability_denied", "Cannot send in the current session state.");
      sending = true;
      try {
        const approved = await host.confirm(request.payload, controller.signal);
        if (!approved || !active()) return fail("cancelled", "Message cancelled.");
        const current = sessionState(host);
        if (!current) return fail("no_session_context", "The bound AI session is unavailable.");
        if (!current.canSend || (steering && !current.canSteer)) return fail("capability_denied", "The session state changed.");
        return successResponse(request.requestId, ThMiniAppSessionResultSchema.parse(await host.send(request.payload)));
      } catch {
        return fail("bridge_request_failed", "The message could not be sent.");
      } finally {
        sending = false;
      }
    },
  };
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
export function createThMiniAppBridgeHost(options: ThMiniAppBridgeHostOptions & { token: string; onSessionStateScript?: (script: string) => void }) {
  const session = createSessionChannel(options);
  if (options.onSessionStateScript) session.watch((state) => {
    const data = JSON.stringify({ channel: TH_MINI_APP_SDK_CHANNEL, version: TH_MINI_APP_SDK_CHANNEL_VERSION, type: "session.stateChanged", state })
      .replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
    options.onSessionStateScript?.(`window.dispatchEvent(new MessageEvent("message", { data: ${data} })); true;`);
  });
  return {
    close: session.close,
    /** Returns undefined for unrelated, malformed, or unauthenticated messages. */
    async handleMessage(data: unknown): Promise<ThMiniAppSdkResponse | undefined> {
      const parsed = ThMiniAppWebViewBridgeRequestSchema.safeParse(data);
      if (!parsed.success || parsed.data.token !== options.token) return undefined;
      return session.execute(parsed.data.request);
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
  const session = createSessionChannel(options);
  let port: MessagePort | undefined;
  let closed = false;
  let agentSequence = 0;
  const pendingAgentCalls = new Map<string, { resolve: (result: ThMiniAppAgentFrontendResult) => void; reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout> }>();

  function settleAgentCall(requestId: string, settle: (entry: NonNullable<ReturnType<typeof pendingAgentCalls.get>>) => void) {
    const entry = pendingAgentCalls.get(requestId);
    if (!entry) return false;
    pendingAgentCalls.delete(requestId);
    if (entry.timer) clearTimeout(entry.timer);
    settle(entry);
    return true;
  }

  function postAgentCancel(requestId: string) {
    const currentPort = port;
    if (closed || !currentPort) return false;
    try {
      currentPort.postMessage(ThMiniAppAgentHostCancelMessageSchema.parse({
        channel: TH_MINI_APP_AGENT_CHANNEL,
        version: TH_MINI_APP_AGENT_CHANNEL_VERSION,
        type: "agent.cancel",
        requestId,
      }));
      return true;
    } catch {
      return false;
    }
  }

  const handlePortMessage = async (currentPort: MessagePort, event: MessageEvent) => {
    if (closed || port !== currentPort) return;
    const agentResponse = ThMiniAppAgentFrontendResponseSchema.safeParse(event.data);
    if (agentResponse.success) {
      const response = agentResponse.data;
      if (response.ok) {
        const result = (response as Extract<typeof response, { ok: true }>).result;
        settleAgentCall(response.requestId, (entry) => entry.resolve(result));
      } else {
        const error = (response as Extract<typeof response, { ok: false }>).error;
        settleAgentCall(response.requestId, (entry) => entry.reject(Object.assign(
          new Error(error.message),
          { code: error.code },
        )));
      }
      return;
    }
    const parsed = ThMiniAppSdkRequestSchema.safeParse(event.data);
    if (!parsed.success) return;
    const response = await session.execute(parsed.data);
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
      session.watch((state) => port?.postMessage({
        channel: TH_MINI_APP_SDK_CHANNEL, version: TH_MINI_APP_SDK_CHANNEL_VERSION, type: "session.stateChanged", state,
      }));
      return true;
    },
    invokeAgentTool(input: { requestId?: string; tool: string; arguments: Record<string, unknown>; timeoutMs?: number }): Promise<ThMiniAppAgentFrontendResult> {
      if (closed || !port) return Promise.reject(Object.assign(new Error("The TH App agent surface is not mounted."), { code: "AGENT_SURFACE_UNAVAILABLE" }));
      const requestId = input.requestId ?? `th-mini-app-agent-${Date.now().toString(36)}-${++agentSequence}`;
      if (pendingAgentCalls.has(requestId)) {
        return Promise.reject(Object.assign(new Error("The TH App agent request is already pending."), { code: "AGENT_TOOL_EXECUTION_FAILED" }));
      }
      const message = ThMiniAppAgentHostInvokeMessageSchema.parse({
        channel: TH_MINI_APP_AGENT_CHANNEL,
        version: TH_MINI_APP_AGENT_CHANNEL_VERSION,
        type: "agent.invoke",
        requestId,
        tool: input.tool,
        arguments: input.arguments,
      });
      return new Promise((resolve, reject) => {
        const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 10_000, 1), 5 * 60_000);
        const timer = setTimeout(() => {
          postAgentCancel(requestId);
          settleAgentCall(requestId, (entry) => entry.reject(Object.assign(new Error("The TH App agent tool timed out."), { code: "AGENT_TOOL_TIMEOUT" })));
        }, timeoutMs);
        pendingAgentCalls.set(requestId, { resolve, reject, timer });
        try {
          port!.postMessage(message);
        } catch (error) {
          settleAgentCall(requestId, (entry) => entry.reject(Object.assign(
            new Error(error instanceof Error ? error.message : "The TH App agent surface was lost."),
            { code: "AGENT_SURFACE_LOST" },
          )));
        }
      });
    },
    cancelAgentTool(requestId: string, message = "The TH App agent tool call was cancelled."): boolean {
      const entry = pendingAgentCalls.get(requestId);
      if (closed || !port || !entry) return false;
      postAgentCancel(requestId);
      settleAgentCall(requestId, (pending) => pending.reject(Object.assign(new Error(message), { code: "AGENT_TOOL_CANCELLED" })));
      return true;
    },
    notifyAgentInvoked(input: { invocationId: string; tool: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }; isError: boolean }) {
      if (closed || !port) return false;
      try {
        port.postMessage(ThMiniAppAgentHostInvokedMessageSchema.parse({
          channel: TH_MINI_APP_AGENT_CHANNEL,
          version: TH_MINI_APP_AGENT_CHANNEL_VERSION,
          type: "agent.invoked",
          ...input,
        }));
        return true;
      } catch {
        return false;
      }
    },
    close() {
      closed = true;
      session.close();
      for (const [requestId, entry] of pendingAgentCalls) {
        if (entry.timer) clearTimeout(entry.timer);
        entry.reject(Object.assign(new Error("The TH App agent surface was lost."), { code: "AGENT_SURFACE_LOST" }));
        pendingAgentCalls.delete(requestId);
      }
      const current = port;
      port = undefined;
      if (!current) return;
      current.onmessage = null;
      current.close();
    },
  };
}

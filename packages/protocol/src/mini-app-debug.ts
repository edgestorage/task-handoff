import { z } from "zod";
import { MiniAppCapabilitySchema, MiniAppDigestSchema, MiniAppIdSchema } from "@task-handoff/mini-app-protocol";
import { MiniAppSdkRequestSchema, MiniAppSdkResponseSchema } from "@task-handoff/mini-app-protocol/method";

export const MINI_APP_DEBUG_PROTOCOL_VERSION = "2026-11-29";
export const MINI_APP_DEBUG_PROFILE = "mini-app-cdp@1";
export const MINI_APP_DEBUG_MCP_TOOL = "mini_app_debug_access";
export const MINI_APP_DEBUG_REQUEST_TTL_MS = 5 * 60_000;
export const MINI_APP_DEBUG_ACCESS_TTL_MS = 10 * 60_000;
export const MINI_APP_DEBUG_DEFAULT_WAIT_MS = 2_000;
export const MINI_APP_DEBUG_MAX_CDP_MESSAGE_BYTES = 2 * 1024 * 1024;
export const MINI_APP_DEBUG_TRACE_METHOD = "MiniAppDebug.trace";
export const MINI_APP_DEBUG_CONTROL_PLANE_HEADER = "x-task-handoff-control-plane-id";

const MINI_APP_DEBUG_CDP_ALLOWED_DOMAINS = new Set([
  "Accessibility",
  "CSS",
  "Console",
  "DOM",
  "DOMSnapshot",
  "DOMStorage",
  "Debugger",
  "Emulation",
  "Input",
  "Inspector",
  "Log",
  "MiniAppDebug",
  "Network",
  "Overlay",
  "Page",
  "Performance",
  "Profiler",
  "Runtime",
  "Schema",
]);
const MINI_APP_DEBUG_CDP_DENIED_METHODS = new Set([
  "Page.navigate",
]);

/** The Mini App target profile never exposes the browser target directory,
 * cross-target attachment, request interception, or host navigation. */
export function supportsMiniAppDebugCdpMethod(input: unknown): input is string {
  if (typeof input !== "string") return false;
  const method = input.trim();
  if (!method || method.length > 240 || !/^[A-Za-z][A-Za-z0-9]*\.[A-Za-z][A-Za-z0-9]*$/.test(method)) return false;
  if (MINI_APP_DEBUG_CDP_DENIED_METHODS.has(method)) return false;
  const domain = method.slice(0, method.indexOf("."));
  return MINI_APP_DEBUG_CDP_ALLOWED_DOMAINS.has(domain);
}

export function assertMiniAppDebugCdpMethod(input: unknown) {
  if (!supportsMiniAppDebugCdpMethod(input)) {
    throw Object.assign(new Error("The CDP method is outside the Mini App debug profile."), {
      code: "MINI_APP_DEBUG_CDP_METHOD_DENIED",
    });
  }
  return input.trim();
}

const DebugRefSchema = z.string().trim().min(1).max(240);
const DebugMessageSchema = z.string().trim().min(1).max(2_000);
export const MiniAppDebugErrorCodeSchema = z.string().trim().min(1).max(120);
export type MiniAppDebugErrorCode = z.infer<typeof MiniAppDebugErrorCodeSchema>;

export const MiniAppDebugSessionBindingSchema = z
  .object({
    instanceId: z.string().trim().min(1).max(160),
    appId: MiniAppIdSchema,
    revision: z.number().int().positive(),
    frontendDigest: MiniAppDigestSchema,
    backendDigest: MiniAppDigestSchema.optional(),
    viewId: DebugRefSchema,
    bridgeSessionId: DebugRefSchema,
    openingLeaseId: DebugRefSchema,
    actorRef: DebugRefSchema,
  })
  .strict();
export type MiniAppDebugSessionBinding = z.infer<typeof MiniAppDebugSessionBindingSchema>;

/**
 * A debug request is created from an App revision before any Electron surface
 * exists. Lease, Bridge, view, and actor identities are added only after the
 * claim opens the surface and creates the full session binding.
 */
export const MiniAppDebugRequestBindingSchema = z
  .object({
    instanceId: z.string().trim().min(1).max(160),
    appId: MiniAppIdSchema,
    revision: z.number().int().positive(),
    frontendDigest: MiniAppDigestSchema,
    backendDigest: MiniAppDigestSchema.optional(),
  })
  .strict();
export type MiniAppDebugRequestBinding = z.infer<typeof MiniAppDebugRequestBindingSchema>;

export const MiniAppDebugSessionStatusSchema = z.enum([
  "requested",
  "opening",
  "ready",
  "failed",
  "expired",
  "revoked",
  "closed",
]);
export type MiniAppDebugSessionStatus = z.infer<typeof MiniAppDebugSessionStatusSchema>;

export const MiniAppDebugSessionSchema = z
  .object({
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema.optional(),
    controlPlaneId: DebugRefSchema.optional(),
    binding: MiniAppDebugSessionBindingSchema,
    status: MiniAppDebugSessionStatusSchema,
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
  })
  .strict();
export type MiniAppDebugSession = z.infer<typeof MiniAppDebugSessionSchema>;

export const MiniAppDebugSessionCreateInputSchema = z
  .object({
    requestRef: DebugRefSchema,
    binding: MiniAppDebugSessionBindingSchema,
  })
  .strict();
export type MiniAppDebugSessionCreateInput = z.infer<typeof MiniAppDebugSessionCreateInputSchema>;

export const MiniAppDebugSessionQuerySchema = z
  .object({ debugSessionRef: DebugRefSchema })
  .strict();
export type MiniAppDebugSessionQuery = z.infer<typeof MiniAppDebugSessionQuerySchema>;

export const MiniAppDebugAttachInputSchema = z
  .object({
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema,
  })
  .strict();
export type MiniAppDebugAttachInput = z.infer<typeof MiniAppDebugAttachInputSchema>;

export const MiniAppDebugCloseInputSchema = z
  .object({ debugSessionRef: DebugRefSchema })
  .strict();
export type MiniAppDebugCloseInput = z.infer<typeof MiniAppDebugCloseInputSchema>;

export const MiniAppDebugAccessInputSchema = z
  .object({
    appId: MiniAppIdSchema.optional(),
    expectedRevision: z.number().int().positive().optional(),
    requestRef: DebugRefSchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const isNewRequest = value.appId !== undefined || value.expectedRevision !== undefined;
    if (value.requestRef !== undefined && isNewRequest) {
      context.addIssue({ code: "custom", message: "requestRef cannot be combined with appId or expectedRevision." });
      return;
    }
    if (value.requestRef !== undefined) return;
    if (value.appId === undefined || value.expectedRevision === undefined) {
      context.addIssue({ code: "custom", message: "Provide appId and expectedRevision, or requestRef." });
    }
  });
export type MiniAppDebugAccessInput = z.infer<typeof MiniAppDebugAccessInputSchema>;

export const MiniAppDebugAccessReadySchema = z
  .object({
    status: z.literal("ready"),
    requestRef: DebugRefSchema,
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema,
    appId: MiniAppIdSchema,
    revision: z.number().int().positive(),
    cdpWebSocketUrl: z.string().url().max(4_096),
    token: z.string().trim().min(1).max(512),
    expiresAt: z.string().datetime(),
    protocolVersion: z.literal(MINI_APP_DEBUG_PROTOCOL_VERSION),
    profile: z.literal(MINI_APP_DEBUG_PROFILE),
  })
  .strict();
export type MiniAppDebugAccessReady = z.infer<typeof MiniAppDebugAccessReadySchema>;

export const MiniAppDebugAccessPendingSchema = z
  .object({
    status: z.literal("pending"),
    requestRef: DebugRefSchema,
    expiresAt: z.string().datetime(),
    message: DebugMessageSchema,
  })
  .strict();
export type MiniAppDebugAccessPending = z.infer<typeof MiniAppDebugAccessPendingSchema>;

const accessFailureBase = {
  code: MiniAppDebugErrorCodeSchema,
  message: DebugMessageSchema,
};

export const MiniAppDebugAccessResultSchema = z.discriminatedUnion("status", [
  MiniAppDebugAccessReadySchema,
  MiniAppDebugAccessPendingSchema,
  z.object({
    status: z.literal("unsupported"),
    ...accessFailureBase,
    requestRef: DebugRefSchema.optional(),
  }).strict(),
  z.object({
    status: z.literal("denied"),
    ...accessFailureBase,
    requestRef: DebugRefSchema.optional(),
  }).strict(),
  z.object({
    status: z.literal("expired"),
    ...accessFailureBase,
    requestRef: DebugRefSchema,
  }).strict(),
  z.object({
    status: z.literal("failed"),
    ...accessFailureBase,
    requestRef: DebugRefSchema.optional(),
    retryable: z.boolean().default(false),
  }).strict(),
]);
export type MiniAppDebugAccessResult = z.infer<typeof MiniAppDebugAccessResultSchema>;

// MCP tool output declarations must be one object shape. The service still
// validates every response through MiniAppDebugAccessResultSchema first.
export const MiniAppDebugAccessToolOutputSchema = z
  .object({
    status: z.enum(["ready", "pending", "unsupported", "denied", "expired", "failed"]),
    requestRef: DebugRefSchema.optional(),
    debugSessionRef: DebugRefSchema.optional(),
    targetRef: DebugRefSchema.optional(),
    appId: MiniAppIdSchema.optional(),
    revision: z.number().int().positive().optional(),
    cdpWebSocketUrl: z.string().url().max(4_096).optional(),
    token: z.string().trim().min(1).max(512).optional(),
    expiresAt: z.string().datetime().optional(),
    protocolVersion: z.literal(MINI_APP_DEBUG_PROTOCOL_VERSION).optional(),
    profile: z.literal(MINI_APP_DEBUG_PROFILE).optional(),
    code: MiniAppDebugErrorCodeSchema.optional(),
    message: DebugMessageSchema.optional(),
    retryable: z.boolean().optional(),
  })
  .strip();
export type MiniAppDebugAccessToolOutput = z.infer<typeof MiniAppDebugAccessToolOutputSchema>;

export const MiniAppDebugRequestStateSchema = z.enum([
  "pending",
  "claimed",
  "opening",
  "ready",
  "failed",
  "expired",
  "cancelled",
  "revoked",
]);
export type MiniAppDebugRequestState = z.infer<typeof MiniAppDebugRequestStateSchema>;

export const MiniAppDebugRequestSchema = z
  .object({
    requestRef: DebugRefSchema,
    binding: MiniAppDebugRequestBindingSchema,
    controlPlaneId: DebugRefSchema.optional(),
    state: MiniAppDebugRequestStateSchema,
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    debugSessionRef: DebugRefSchema.optional(),
    targetRef: DebugRefSchema.optional(),
  })
  .strict();
export type MiniAppDebugRequest = z.infer<typeof MiniAppDebugRequestSchema>;

/** Authoritative reconnect snapshot for requests a host may claim. Terminal
 * entries are retained briefly so a host that missed the live event can still
 * report why a request is no longer actionable. */
export const MiniAppDebugRequestSnapshotSchema = z
  .object({
    instanceId: z.string().trim().min(1).max(160),
    requests: z.array(MiniAppDebugRequestSchema).max(100),
  })
  .strict();
export type MiniAppDebugRequestSnapshot = z.infer<typeof MiniAppDebugRequestSnapshotSchema>;

/** Trusted Electron UI creates a host-owned request before claiming it. */
export const MiniAppDebugHostRequestInputSchema = z
  .object({
    expectedRevision: z.number().int().positive(),
  })
  .strict();
export type MiniAppDebugHostRequestInput = z.infer<typeof MiniAppDebugHostRequestInputSchema>;

export const MiniAppDebugClaimInputSchema = z
  .object({
    requestRef: DebugRefSchema,
    hostRef: DebugRefSchema,
  })
  .strict();
export type MiniAppDebugClaimInput = z.infer<typeof MiniAppDebugClaimInputSchema>;

export const MiniAppDebugClaimResultSchema = z
  .object({
    requestRef: DebugRefSchema,
    debugSessionRef: DebugRefSchema,
    binding: MiniAppDebugRequestBindingSchema,
    expiresAt: z.string().datetime(),
  })
  .strict();
export type MiniAppDebugClaimResult = z.infer<typeof MiniAppDebugClaimResultSchema>;

/** Denying an AI-owned request only consumes the current Control Plane's
 * approval opportunity; another eligible Control Plane may still approve it. */
export const MiniAppDebugDenyResultSchema = z
  .object({
    requestRef: DebugRefSchema,
    denied: z.literal(true),
  })
  .strict();
export type MiniAppDebugDenyResult = z.infer<typeof MiniAppDebugDenyResultSchema>;

/** The trusted UI activates a claimed request after it has created the new
 * opening lease and Bridge session. Actor identity is derived by the server. */
export const MiniAppDebugSessionActivateInputSchema = z
  .object({
    requestRef: DebugRefSchema,
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema,
    viewId: DebugRefSchema,
    bridgeSessionId: DebugRefSchema,
    openingLeaseId: DebugRefSchema,
  })
  .strict();
export type MiniAppDebugSessionActivateInput = z.infer<typeof MiniAppDebugSessionActivateInputSchema>;

/** Returned only to the trusted Electron renderer host. */
export const MiniAppDebugHostRegistrationSchema = z
  .object({
    hostToken: z.string().trim().min(1).max(512),
    hostRelayPath: z.string().trim().regex(/^\/(?!\/)/).max(4_096),
    expiresAt: z.string().datetime(),
  })
  .strict();
export type MiniAppDebugHostRegistration = z.infer<typeof MiniAppDebugHostRegistrationSchema>;

export const MiniAppDebugSessionReadySchema = z
  .object({
    debugSession: MiniAppDebugSessionSchema,
    host: MiniAppDebugHostRegistrationSchema,
    cdpWebSocketUrl: z.string().url().max(4_096),
    cdpToken: z.string().trim().min(1).max(512),
  })
  .strict();
export type MiniAppDebugSessionReady = z.infer<typeof MiniAppDebugSessionReadySchema>;

export const MiniAppDebugHostClientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("register"),
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema,
  }).strict(),
  z.object({
    type: z.literal("event"),
    method: z.string().trim().min(1).max(240),
    params: z.unknown().optional(),
  }).strict(),
  z.object({
    type: z.literal("response"),
    id: z.number().int().nonnegative(),
    result: z.unknown().optional(),
    error: z.object({
      code: z.number().int(),
      message: z.string().min(1).max(4_000),
      data: z.unknown().optional(),
    }).strict().optional(),
  }).strict(),
  z.object({
    type: z.literal("bridge-request"),
    requestId: DebugRefSchema,
    request: MiniAppSdkRequestSchema,
  }).strict(),
  z.object({ type: z.literal("close"), reason: z.string().max(240).optional() }).strict(),
]);
export type MiniAppDebugHostClientMessage = z.infer<typeof MiniAppDebugHostClientMessageSchema>;

export const MiniAppDebugRequestChangedEventSchema = z
  .object({
    type: z.literal("mini-app.debug.request.changed"),
    requestRef: DebugRefSchema,
    instanceId: z.string().trim().min(1).max(160),
    appId: MiniAppIdSchema,
    revision: z.number().int().positive(),
    state: MiniAppDebugRequestStateSchema,
    expiresAt: z.string().datetime(),
  })
  .strict();
export type MiniAppDebugRequestChangedEvent = z.infer<typeof MiniAppDebugRequestChangedEventSchema>;

export const MiniAppDebugSessionChangedEventSchema = z
  .object({
    type: z.literal("mini-app.debug.session.changed"),
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema.optional(),
    instanceId: z.string().trim().min(1).max(160),
    appId: MiniAppIdSchema,
    revision: z.number().int().positive(),
    status: MiniAppDebugSessionStatusSchema,
    expiresAt: z.string().datetime(),
  })
  .strict();
export type MiniAppDebugSessionChangedEvent = z.infer<typeof MiniAppDebugSessionChangedEventSchema>;

export const MiniAppDebugCdpCommandSchema = z
  .object({
    type: z.literal("command"),
    id: z.number().int().nonnegative(),
    method: z.string().trim().min(1).max(240),
    params: z.unknown().optional(),
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema,
  })
  .strict();
export type MiniAppDebugCdpCommand = z.infer<typeof MiniAppDebugCdpCommandSchema>;

export const MiniAppDebugCdpHelloSchema = z
  .object({
    type: z.literal("hello"),
    protocolVersion: z.literal(MINI_APP_DEBUG_PROTOCOL_VERSION),
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema,
    profile: z.literal(MINI_APP_DEBUG_PROFILE),
  })
  .strict();

export const MiniAppDebugCdpResponseSchema = z
  .object({
    type: z.literal("response"),
    id: z.number().int().nonnegative(),
    result: z.unknown().optional(),
    error: z.object({
      code: z.number().int(),
      message: z.string().min(1).max(4_000),
      data: z.unknown().optional(),
    }).strict().optional(),
  })
  .strict();

/** Envelope-level protocol failures that cannot be correlated to a command ID. */
export const MiniAppDebugCdpErrorSchema = z
  .object({
    type: z.literal("error"),
    id: z.number().int().nonnegative().optional(),
    code: z.string().trim().min(1).max(120),
    message: DebugMessageSchema,
    data: z.unknown().optional(),
  })
  .strict();

export const MiniAppDebugCdpEventSchema = z
  .object({
    type: z.literal("event"),
    sequence: z.number().int().nonnegative(),
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema,
    method: z.string().trim().min(1).max(240),
    params: z.unknown().optional(),
  })
  .strict();

export const MiniAppDebugCdpRevokedSchema = z
  .object({
    type: z.literal("revoked"),
    code: MiniAppDebugErrorCodeSchema,
    message: DebugMessageSchema,
  })
  .strict();

export const MiniAppDebugCdpServerMessageSchema = z.discriminatedUnion("type", [
  MiniAppDebugCdpHelloSchema,
  MiniAppDebugCdpResponseSchema,
  MiniAppDebugCdpEventSchema,
  MiniAppDebugCdpErrorSchema,
  MiniAppDebugCdpRevokedSchema,
]);
export type MiniAppDebugCdpServerMessage = z.infer<typeof MiniAppDebugCdpServerMessageSchema>;

export const MiniAppDebugHostCallTraceSchema = z
  .object({
    at: z.string().datetime(),
    operation: z.string().trim().min(1).max(120),
    capability: z.union([MiniAppCapabilitySchema, z.literal("app")]),
    outcome: z.enum(["allowed", "denied", "failed"]),
  })
  .strict();
export type MiniAppDebugHostCallTrace = z.infer<typeof MiniAppDebugHostCallTraceSchema>;

export const MiniAppDebugStderrTraceSchema = z
  .object({
    at: z.string().datetime(),
    line: z.string().max(2_000),
  })
  .strict();
export type MiniAppDebugStderrTrace = z.infer<typeof MiniAppDebugStderrTraceSchema>;

export const MiniAppDebugInvocationTraceStartSchema = z
  .object({
    phase: z.literal("start"),
    requestId: z.string().trim().min(1).max(160),
    method: z.string().trim().min(1).max(160),
    at: z.string().datetime(),
    inputBytes: z.number().int().nonnegative(),
  })
  .strict();

export const MiniAppDebugInvocationTraceEndSchema = z
  .object({
    phase: z.literal("end"),
    requestId: z.string().trim().min(1).max(160),
    method: z.string().trim().min(1).max(160),
    at: z.string().datetime(),
    durationMs: z.number().int().nonnegative(),
    ok: z.boolean(),
    inputBytes: z.number().int().nonnegative(),
    resultBytes: z.number().int().nonnegative(),
    errorCode: z.string().trim().min(1).max(120).optional(),
    errorStack: z.string().max(8_000).optional(),
    hostCalls: z.array(MiniAppDebugHostCallTraceSchema).max(100),
    stderr: z.array(MiniAppDebugStderrTraceSchema).max(80),
    hostCallsTruncated: z.boolean(),
    stderrTruncated: z.boolean(),
  })
  .strict();
export type MiniAppDebugInvocationTraceStart = z.infer<typeof MiniAppDebugInvocationTraceStartSchema>;
export type MiniAppDebugInvocationTraceEnd = z.infer<typeof MiniAppDebugInvocationTraceEndSchema>;

export const MiniAppDebugInvocationTraceSchema = z.discriminatedUnion("phase", [
  MiniAppDebugInvocationTraceStartSchema,
  MiniAppDebugInvocationTraceEndSchema,
]);
export type MiniAppDebugInvocationTrace = z.infer<typeof MiniAppDebugInvocationTraceSchema>;

export const MiniAppDebugHostServerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("ready"),
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema,
    protocolVersion: z.literal(MINI_APP_DEBUG_PROTOCOL_VERSION),
    profile: z.literal(MINI_APP_DEBUG_PROFILE),
  }).strict(),
  z.object({
    type: z.literal("command"),
    id: z.number().int().nonnegative(),
    method: z.string().trim().min(1).max(240),
    params: z.unknown().optional(),
  }).strict(),
  z.object({
    type: z.literal("bridge-response"),
    requestId: DebugRefSchema,
    response: MiniAppSdkResponseSchema,
  }).strict(),
  z.object({
    type: z.literal("trace"),
    trace: MiniAppDebugInvocationTraceSchema,
  }).strict(),
  z.object({
    type: z.literal("revoked"),
    code: MiniAppDebugErrorCodeSchema,
    message: DebugMessageSchema,
  }).strict(),
]);
export type MiniAppDebugHostServerMessage = z.infer<typeof MiniAppDebugHostServerMessageSchema>;

export const MiniAppDebugTransportSchema = z.enum(["webview", "devtools", "cdp-websocket", "mcp"]);
export type MiniAppDebugTransport = z.infer<typeof MiniAppDebugTransportSchema>;

/** Additive instance/Control Plane capability. Missing or malformed data disables debugging. */
export const MiniAppDebugCapabilitiesSchema = z
  .object({
    protocolVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    supported: z.boolean().default(false),
    transports: z.array(MiniAppDebugTransportSchema).max(16).default([]),
    profiles: z.array(z.literal(MINI_APP_DEBUG_PROFILE)).max(8).default([]),
    mcpTool: z.literal(MINI_APP_DEBUG_MCP_TOOL).optional(),
  })
  .strip();
export type MiniAppDebugCapabilities = z.infer<typeof MiniAppDebugCapabilitiesSchema>;

/** Electron desktop bridge capability; webview/CDP fields describe local host support. */
export const DesktopMiniAppDebugCapabilitiesSchema = z
  .object({
    protocolVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    supported: z.boolean().default(false),
    webview: z.boolean().default(false),
    devtools: z.boolean().default(false),
    cdpWebSocket: z.boolean().default(false),
    mcpTool: z.literal(MINI_APP_DEBUG_MCP_TOOL).optional(),
    profile: z.literal(MINI_APP_DEBUG_PROFILE).optional(),
  })
  .strip();
export type DesktopMiniAppDebugCapabilities = z.infer<typeof DesktopMiniAppDebugCapabilitiesSchema>;

export type MiniAppDebugCapabilityReason =
  | "missing"
  | "malformed"
  | "protocol-mismatch"
  | "disabled"
  | "profile-missing"
  | "transport-missing";

export type MiniAppDebugCapabilityQuery<T> = {
  supported: boolean;
  reason?: MiniAppDebugCapabilityReason;
  capability?: T;
};

export function sanitizeMiniAppDebugCapabilities(input: unknown): MiniAppDebugCapabilities | undefined {
  const parsed = MiniAppDebugCapabilitiesSchema.safeParse(input);
  return parsed.success ? parsed.data : undefined;
}

export function queryMiniAppDebugCapabilities(
  input: unknown,
  options: { requires?: readonly MiniAppDebugTransport[] } = {},
): MiniAppDebugCapabilityQuery<MiniAppDebugCapabilities> {
  if (input === undefined || input === null) return { supported: false, reason: "missing" };
  const parsed = MiniAppDebugCapabilitiesSchema.safeParse(input);
  if (!parsed.success) return { supported: false, reason: "malformed" };
  const capability = parsed.data;
  if (capability.protocolVersion !== MINI_APP_DEBUG_PROTOCOL_VERSION) {
    return { supported: false, reason: "protocol-mismatch", capability };
  }
  if (!capability.supported) return { supported: false, reason: "disabled", capability };
  if (!capability.profiles.includes(MINI_APP_DEBUG_PROFILE)) return { supported: false, reason: "profile-missing", capability };
  const required = options.requires ?? ["cdp-websocket"];
  if (required.some((transport) => !capability.transports.includes(transport))) {
    return { supported: false, reason: "transport-missing", capability };
  }
  return { supported: true, capability };
}

export function sanitizeDesktopMiniAppDebugCapabilities(input: unknown): DesktopMiniAppDebugCapabilities | undefined {
  const parsed = DesktopMiniAppDebugCapabilitiesSchema.safeParse(input);
  return parsed.success ? parsed.data : undefined;
}

export function queryDesktopMiniAppDebugCapabilities(
  input: unknown,
): MiniAppDebugCapabilityQuery<DesktopMiniAppDebugCapabilities> {
  if (input === undefined || input === null) return { supported: false, reason: "missing" };
  const parsed = DesktopMiniAppDebugCapabilitiesSchema.safeParse(input);
  if (!parsed.success) return { supported: false, reason: "malformed" };
  const capability = parsed.data;
  if (capability.protocolVersion !== MINI_APP_DEBUG_PROTOCOL_VERSION) {
    return { supported: false, reason: "protocol-mismatch", capability };
  }
  if (!capability.supported) return { supported: false, reason: "disabled", capability };
  if (capability.profile !== MINI_APP_DEBUG_PROFILE) return { supported: false, reason: "profile-missing", capability };
  if (!capability.webview || !capability.devtools || !capability.cdpWebSocket || capability.mcpTool !== MINI_APP_DEBUG_MCP_TOOL) {
    return { supported: false, reason: "transport-missing", capability };
  }
  return { supported: true, capability };
}

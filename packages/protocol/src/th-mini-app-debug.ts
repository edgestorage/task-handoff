import { z } from "zod";
import { ThMiniAppCapabilitySchema, ThMiniAppDigestSchema, ThMiniAppIdSchema } from "@task-handoff/th-mini-app-protocol";
import { ThMiniAppSdkRequestSchema, ThMiniAppSdkResponseSchema } from "@task-handoff/th-mini-app-protocol/method";

export const TH_MINI_APP_DEBUG_PROTOCOL_VERSION = "2026-11-29";
export const TH_MINI_APP_DEBUG_PROFILE = "th-mini-app-cdp@1";
export const TH_MINI_APP_DEBUG_MCP_TOOL = "th_mini_app_debug_access";
export const TH_MINI_APP_DEBUG_REQUEST_TTL_MS = 5 * 60_000;
export const TH_MINI_APP_DEBUG_ACCESS_TTL_MS = 10 * 60_000;
export const TH_MINI_APP_DEBUG_DEFAULT_WAIT_MS = 2_000;
export const TH_MINI_APP_DEBUG_MAX_CDP_MESSAGE_BYTES = 2 * 1024 * 1024;
export const TH_MINI_APP_DEBUG_TRACE_METHOD = "ThMiniAppDebug.trace";
export const TH_MINI_APP_DEBUG_CONTROL_PLANE_HEADER = "x-task-handoff-control-plane-id";
export const TH_MINI_APP_DEBUG_EXPECTED_CONTROL_PLANE_HEADER = "x-task-handoff-th-mini-app-debug-expected-control-plane-id";

const TH_MINI_APP_DEBUG_CDP_ALLOWED_DOMAINS = new Set([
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
  "ThMiniAppDebug",
  "Network",
  "Overlay",
  "Page",
  "Performance",
  "Profiler",
  "Runtime",
  "Schema",
]);
const TH_MINI_APP_DEBUG_CDP_DENIED_METHODS = new Set([
  "Page.navigate",
]);

/** The TH Mini App target profile never exposes the browser target directory,
 * cross-target attachment, request interception, or host navigation. */
export function supportsThMiniAppDebugCdpMethod(input: unknown): input is string {
  if (typeof input !== "string") return false;
  const method = input.trim();
  if (!method || method.length > 240 || !/^[A-Za-z][A-Za-z0-9]*\.[A-Za-z][A-Za-z0-9]*$/.test(method)) return false;
  if (TH_MINI_APP_DEBUG_CDP_DENIED_METHODS.has(method)) return false;
  const domain = method.slice(0, method.indexOf("."));
  return TH_MINI_APP_DEBUG_CDP_ALLOWED_DOMAINS.has(domain);
}

export function assertThMiniAppDebugCdpMethod(input: unknown) {
  if (!supportsThMiniAppDebugCdpMethod(input)) {
    throw Object.assign(new Error("The CDP method is outside the TH Mini App debug profile."), {
      code: "TH_MINI_APP_DEBUG_CDP_METHOD_DENIED",
    });
  }
  return input.trim();
}

const DebugRefSchema = z.string().trim().min(1).max(240);
const DebugMessageSchema = z.string().trim().min(1).max(2_000);
export const ThMiniAppDebugErrorCodeSchema = z.string().trim().min(1).max(120);
export type ThMiniAppDebugErrorCode = z.infer<typeof ThMiniAppDebugErrorCodeSchema>;

export const ThMiniAppDebugSessionBindingInputSchema = z
  .object({
    instanceId: z.string().trim().min(1).max(160),
    appId: ThMiniAppIdSchema,
    revision: z.number().int().positive(),
    frontendDigest: ThMiniAppDigestSchema,
    backendDigest: ThMiniAppDigestSchema.optional(),
    viewId: DebugRefSchema,
    bridgeSessionId: DebugRefSchema,
    openingLeaseId: DebugRefSchema,
    actorRef: DebugRefSchema,
  });
export const ThMiniAppDebugSessionBindingSchema = ThMiniAppDebugSessionBindingInputSchema.strip();
export type ThMiniAppDebugSessionBinding = z.infer<typeof ThMiniAppDebugSessionBindingSchema>;

/**
 * A debug request is created from an App revision before any Electron surface
 * exists. Lease, Bridge, view, and actor identities are added only after the
 * claim opens the surface and creates the full session binding.
 */
export const ThMiniAppDebugRequestBindingInputSchema = z
  .object({
    instanceId: z.string().trim().min(1).max(160),
    appId: ThMiniAppIdSchema,
    revision: z.number().int().positive(),
    frontendDigest: ThMiniAppDigestSchema,
    backendDigest: ThMiniAppDigestSchema.optional(),
  });
export const ThMiniAppDebugRequestBindingSchema = ThMiniAppDebugRequestBindingInputSchema.strip();
export type ThMiniAppDebugRequestBinding = z.infer<typeof ThMiniAppDebugRequestBindingSchema>;

export const ThMiniAppDebugSessionStatusSchema = z.enum([
  "requested",
  "opening",
  "ready",
  "failed",
  "expired",
  "revoked",
  "closed",
]);
export type ThMiniAppDebugSessionStatus = z.infer<typeof ThMiniAppDebugSessionStatusSchema>;

export const ThMiniAppDebugSessionSchema = z
  .object({
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema.optional(),
    controlPlaneId: DebugRefSchema.optional(),
    binding: ThMiniAppDebugSessionBindingSchema,
    status: ThMiniAppDebugSessionStatusSchema,
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
  })
  .strip();
export type ThMiniAppDebugSession = z.infer<typeof ThMiniAppDebugSessionSchema>;

export const ThMiniAppDebugSessionCreateInputSchema = z
  .object({
    requestRef: DebugRefSchema,
    binding: ThMiniAppDebugSessionBindingInputSchema,
  });
export type ThMiniAppDebugSessionCreateInput = z.infer<typeof ThMiniAppDebugSessionCreateInputSchema>;

export const ThMiniAppDebugSessionQuerySchema = z
  .object({ debugSessionRef: DebugRefSchema });
export type ThMiniAppDebugSessionQuery = z.infer<typeof ThMiniAppDebugSessionQuerySchema>;

export const ThMiniAppDebugAttachInputSchema = z
  .object({
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema,
  });
export type ThMiniAppDebugAttachInput = z.infer<typeof ThMiniAppDebugAttachInputSchema>;

export const ThMiniAppDebugCloseInputSchema = z
  .object({ debugSessionRef: DebugRefSchema });
export type ThMiniAppDebugCloseInput = z.infer<typeof ThMiniAppDebugCloseInputSchema>;

export const ThMiniAppDebugAccessInputSchema = z
  .object({
    appId: ThMiniAppIdSchema.optional().describe("Start a request with appId and expectedRevision together."),
    expectedRevision: z.number().int().positive().optional().describe("Exact revision of the app to debug."),
    requestRef: DebugRefSchema.optional().describe("From a pending result. Omit both appId and expectedRevision when continuing."),
  })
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
export type ThMiniAppDebugAccessInput = z.infer<typeof ThMiniAppDebugAccessInputSchema>;

export const ThMiniAppDebugAccessReadySchema = z
  .object({
    status: z.literal("ready"),
    requestRef: DebugRefSchema,
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema,
    appId: ThMiniAppIdSchema,
    revision: z.number().int().positive(),
    cdpWebSocketUrl: z.string().url().max(4_096),
    token: z.string().trim().min(1).max(512),
    expiresAt: z.string().datetime(),
    protocolVersion: z.literal(TH_MINI_APP_DEBUG_PROTOCOL_VERSION),
    profile: z.literal(TH_MINI_APP_DEBUG_PROFILE),
  })
  .strip();
export type ThMiniAppDebugAccessReady = z.infer<typeof ThMiniAppDebugAccessReadySchema>;

export const ThMiniAppDebugAccessPendingSchema = z
  .object({
    status: z.literal("pending"),
    requestRef: DebugRefSchema,
    expiresAt: z.string().datetime(),
    message: DebugMessageSchema,
  })
  .strip();
export type ThMiniAppDebugAccessPending = z.infer<typeof ThMiniAppDebugAccessPendingSchema>;

const accessFailureBase = {
  code: ThMiniAppDebugErrorCodeSchema,
  message: DebugMessageSchema,
};

export const ThMiniAppDebugAccessResultSchema = z.discriminatedUnion("status", [
  ThMiniAppDebugAccessReadySchema,
  ThMiniAppDebugAccessPendingSchema,
  z.object({
    status: z.literal("unsupported"),
    ...accessFailureBase,
    requestRef: DebugRefSchema.optional(),
  }).strip(),
  z.object({
    status: z.literal("denied"),
    ...accessFailureBase,
    requestRef: DebugRefSchema.optional(),
  }).strip(),
  z.object({
    status: z.literal("expired"),
    ...accessFailureBase,
    requestRef: DebugRefSchema,
  }).strip(),
  z.object({
    status: z.literal("failed"),
    ...accessFailureBase,
    requestRef: DebugRefSchema.optional(),
    retryable: z.boolean().default(false),
  }).strip(),
]);
export type ThMiniAppDebugAccessResult = z.infer<typeof ThMiniAppDebugAccessResultSchema>;

// MCP tool output declarations must be one object shape. The service still
// validates every response through ThMiniAppDebugAccessResultSchema first.
export const ThMiniAppDebugAccessToolOutputSchema = z
  .object({
    status: z.enum(["ready", "pending", "unsupported", "denied", "expired", "failed"]),
    requestRef: DebugRefSchema.optional(),
    debugSessionRef: DebugRefSchema.optional(),
    targetRef: DebugRefSchema.optional(),
    appId: ThMiniAppIdSchema.optional(),
    revision: z.number().int().positive().optional(),
    cdpWebSocketUrl: z.string().url().max(4_096).optional(),
    token: z.string().trim().min(1).max(512).optional(),
    expiresAt: z.string().datetime().optional(),
    protocolVersion: z.literal(TH_MINI_APP_DEBUG_PROTOCOL_VERSION).optional(),
    profile: z.literal(TH_MINI_APP_DEBUG_PROFILE).optional(),
    code: ThMiniAppDebugErrorCodeSchema.optional(),
    message: DebugMessageSchema.optional(),
    retryable: z.boolean().optional(),
  })
  .strip();
export type ThMiniAppDebugAccessToolOutput = z.infer<typeof ThMiniAppDebugAccessToolOutputSchema>;

export const ThMiniAppDebugRequestStateSchema = z.enum([
  "pending",
  "claimed",
  "opening",
  "ready",
  "failed",
  "expired",
  "cancelled",
  "revoked",
]);
export type ThMiniAppDebugRequestState = z.infer<typeof ThMiniAppDebugRequestStateSchema>;

export const ThMiniAppDebugRequestSchema = z
  .object({
    requestRef: DebugRefSchema,
    binding: ThMiniAppDebugRequestBindingSchema,
    controlPlaneId: DebugRefSchema.optional(),
    expectedControlPlaneId: DebugRefSchema.optional(),
    state: ThMiniAppDebugRequestStateSchema,
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    debugSessionRef: DebugRefSchema.optional(),
    targetRef: DebugRefSchema.optional(),
  })
  .strip();
export type ThMiniAppDebugRequest = z.infer<typeof ThMiniAppDebugRequestSchema>;

/** Authoritative reconnect snapshot for requests a host may claim. Terminal
 * entries are retained briefly so a host that missed the live event can still
 * report why a request is no longer actionable. */
export const ThMiniAppDebugRequestSnapshotSchema = z
  .object({
    instanceId: z.string().trim().min(1).max(160),
    requests: z.array(ThMiniAppDebugRequestSchema).max(100),
  })
  .strip();
export type ThMiniAppDebugRequestSnapshot = z.infer<typeof ThMiniAppDebugRequestSnapshotSchema>;

/** Trusted Electron UI creates a host-owned request before claiming it. */
export const ThMiniAppDebugHostRequestInputSchema = z
  .object({
    expectedRevision: z.number().int().positive(),
  });
export type ThMiniAppDebugHostRequestInput = z.infer<typeof ThMiniAppDebugHostRequestInputSchema>;

export const ThMiniAppDebugClaimInputSchema = z
  .object({
    requestRef: DebugRefSchema,
    hostRef: DebugRefSchema,
  });
export type ThMiniAppDebugClaimInput = z.infer<typeof ThMiniAppDebugClaimInputSchema>;

export const ThMiniAppDebugClaimResultSchema = z
  .object({
    requestRef: DebugRefSchema,
    debugSessionRef: DebugRefSchema,
    binding: ThMiniAppDebugRequestBindingSchema,
    expiresAt: z.string().datetime(),
  })
  .strip();
export type ThMiniAppDebugClaimResult = z.infer<typeof ThMiniAppDebugClaimResultSchema>;

/** Denying an AI-owned request only consumes the current Control Plane's
 * approval opportunity; another eligible Control Plane may still approve it. */
export const ThMiniAppDebugDenyResultSchema = z
  .object({
    requestRef: DebugRefSchema,
    denied: z.literal(true),
  })
  .strip();
export type ThMiniAppDebugDenyResult = z.infer<typeof ThMiniAppDebugDenyResultSchema>;

/** The trusted UI activates a claimed request after it has created the new
 * opening lease and Bridge session. Actor identity is derived by the server. */
export const ThMiniAppDebugSessionActivateInputSchema = z
  .object({
    requestRef: DebugRefSchema,
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema,
    viewId: DebugRefSchema,
    bridgeSessionId: DebugRefSchema,
    openingLeaseId: DebugRefSchema,
  });
export type ThMiniAppDebugSessionActivateInput = z.infer<typeof ThMiniAppDebugSessionActivateInputSchema>;

/** Returned only to the trusted Electron renderer host. */
export const ThMiniAppDebugHostRegistrationSchema = z
  .object({
    hostToken: z.string().trim().min(1).max(512),
    hostRelayPath: z.string().trim().regex(/^\/(?!\/)/).max(4_096),
    expiresAt: z.string().datetime(),
  })
  .strip();
export type ThMiniAppDebugHostRegistration = z.infer<typeof ThMiniAppDebugHostRegistrationSchema>;

export const ThMiniAppDebugSessionReadySchema = z
  .object({
    debugSession: ThMiniAppDebugSessionSchema,
    host: ThMiniAppDebugHostRegistrationSchema,
    cdpWebSocketUrl: z.string().url().max(4_096),
    cdpToken: z.string().trim().min(1).max(512),
  })
  .strip();
export type ThMiniAppDebugSessionReady = z.infer<typeof ThMiniAppDebugSessionReadySchema>;

export const ThMiniAppDebugHostClientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("register"),
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema,
  }),
  z.object({
    type: z.literal("event"),
    method: z.string().trim().min(1).max(240),
    params: z.unknown().optional(),
  }),
  z.object({
    type: z.literal("response"),
    id: z.number().int().nonnegative(),
    result: z.unknown().optional(),
    error: z.object({
      code: z.number().int(),
      message: z.string().min(1).max(4_000),
      data: z.unknown().optional(),
    }).strip().optional(),
  }),
  z.object({
    type: z.literal("bridge-request"),
    requestId: DebugRefSchema,
    request: ThMiniAppSdkRequestSchema,
  }),
  z.object({ type: z.literal("close"), reason: z.string().max(240).optional() }),
]);
export type ThMiniAppDebugHostClientMessage = z.infer<typeof ThMiniAppDebugHostClientMessageSchema>;

export const ThMiniAppDebugRequestChangedEventSchema = z
  .object({
    type: z.literal("th-mini-app.debug.request.changed"),
    requestRef: DebugRefSchema,
    instanceId: z.string().trim().min(1).max(160),
    appId: ThMiniAppIdSchema,
    revision: z.number().int().positive(),
    state: ThMiniAppDebugRequestStateSchema,
    expiresAt: z.string().datetime(),
    expectedControlPlaneId: DebugRefSchema.optional(),
  })
  .strip();
export type ThMiniAppDebugRequestChangedEvent = z.infer<typeof ThMiniAppDebugRequestChangedEventSchema>;

export const ThMiniAppDebugSessionChangedEventSchema = z
  .object({
    type: z.literal("th-mini-app.debug.session.changed"),
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema.optional(),
    instanceId: z.string().trim().min(1).max(160),
    appId: ThMiniAppIdSchema,
    revision: z.number().int().positive(),
    status: ThMiniAppDebugSessionStatusSchema,
    expiresAt: z.string().datetime(),
  })
  .strip();
export type ThMiniAppDebugSessionChangedEvent = z.infer<typeof ThMiniAppDebugSessionChangedEventSchema>;

export const ThMiniAppDebugCdpCommandSchema = z
  .object({
    type: z.literal("command"),
    id: z.number().int().nonnegative(),
    method: z.string().trim().min(1).max(240),
    params: z.unknown().optional(),
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema,
  })
  .strip();
export type ThMiniAppDebugCdpCommand = z.infer<typeof ThMiniAppDebugCdpCommandSchema>;

export const ThMiniAppDebugCdpHelloSchema = z
  .object({
    type: z.literal("hello"),
    protocolVersion: z.literal(TH_MINI_APP_DEBUG_PROTOCOL_VERSION),
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema,
    profile: z.literal(TH_MINI_APP_DEBUG_PROFILE),
  })
  .strip();

export const ThMiniAppDebugCdpResponseSchema = z
  .object({
    type: z.literal("response"),
    id: z.number().int().nonnegative(),
    result: z.unknown().optional(),
    error: z.object({
      code: z.number().int(),
      message: z.string().min(1).max(4_000),
      data: z.unknown().optional(),
    }).strip().optional(),
  })
  .strip();

/** Envelope-level protocol failures that cannot be correlated to a command ID. */
export const ThMiniAppDebugCdpErrorSchema = z
  .object({
    type: z.literal("error"),
    id: z.number().int().nonnegative().optional(),
    code: z.string().trim().min(1).max(120),
    message: DebugMessageSchema,
    data: z.unknown().optional(),
  })
  .strip();

export const ThMiniAppDebugCdpEventSchema = z
  .object({
    type: z.literal("event"),
    sequence: z.number().int().nonnegative(),
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema,
    method: z.string().trim().min(1).max(240),
    params: z.unknown().optional(),
  })
  .strip();

export const ThMiniAppDebugCdpRevokedSchema = z
  .object({
    type: z.literal("revoked"),
    code: ThMiniAppDebugErrorCodeSchema,
    message: DebugMessageSchema,
  })
  .strip();

export const ThMiniAppDebugCdpServerMessageSchema = z.discriminatedUnion("type", [
  ThMiniAppDebugCdpHelloSchema,
  ThMiniAppDebugCdpResponseSchema,
  ThMiniAppDebugCdpEventSchema,
  ThMiniAppDebugCdpErrorSchema,
  ThMiniAppDebugCdpRevokedSchema,
]);
export type ThMiniAppDebugCdpServerMessage = z.infer<typeof ThMiniAppDebugCdpServerMessageSchema>;

export const ThMiniAppDebugHostCallTraceSchema = z
  .object({
    at: z.string().datetime(),
    operation: z.string().trim().min(1).max(120),
    capability: z.union([ThMiniAppCapabilitySchema, z.literal("app")]),
    outcome: z.enum(["allowed", "denied", "failed"]),
  })
  .strip();
export type ThMiniAppDebugHostCallTrace = z.infer<typeof ThMiniAppDebugHostCallTraceSchema>;

export const ThMiniAppDebugStderrTraceSchema = z
  .object({
    at: z.string().datetime(),
    line: z.string().max(2_000),
  })
  .strip();
export type ThMiniAppDebugStderrTrace = z.infer<typeof ThMiniAppDebugStderrTraceSchema>;

export const ThMiniAppDebugInvocationTraceStartSchema = z
  .object({
    phase: z.literal("start"),
    requestId: z.string().trim().min(1).max(160),
    method: z.string().trim().min(1).max(160),
    at: z.string().datetime(),
    inputBytes: z.number().int().nonnegative(),
  })
  .strip();

export const ThMiniAppDebugInvocationTraceEndSchema = z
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
    hostCalls: z.array(ThMiniAppDebugHostCallTraceSchema).max(100),
    stderr: z.array(ThMiniAppDebugStderrTraceSchema).max(80),
    hostCallsTruncated: z.boolean(),
    stderrTruncated: z.boolean(),
  })
  .strip();
export type ThMiniAppDebugInvocationTraceStart = z.infer<typeof ThMiniAppDebugInvocationTraceStartSchema>;
export type ThMiniAppDebugInvocationTraceEnd = z.infer<typeof ThMiniAppDebugInvocationTraceEndSchema>;

export const ThMiniAppDebugInvocationTraceSchema = z.discriminatedUnion("phase", [
  ThMiniAppDebugInvocationTraceStartSchema,
  ThMiniAppDebugInvocationTraceEndSchema,
]);
export type ThMiniAppDebugInvocationTrace = z.infer<typeof ThMiniAppDebugInvocationTraceSchema>;

export const ThMiniAppDebugHostServerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("ready"),
    debugSessionRef: DebugRefSchema,
    targetRef: DebugRefSchema,
    protocolVersion: z.literal(TH_MINI_APP_DEBUG_PROTOCOL_VERSION),
    profile: z.literal(TH_MINI_APP_DEBUG_PROFILE),
  }).strip(),
  z.object({
    type: z.literal("command"),
    id: z.number().int().nonnegative(),
    method: z.string().trim().min(1).max(240),
    params: z.unknown().optional(),
  }).strip(),
  z.object({
    type: z.literal("bridge-response"),
    requestId: DebugRefSchema,
    response: ThMiniAppSdkResponseSchema,
  }).strip(),
  z.object({
    type: z.literal("trace"),
    trace: ThMiniAppDebugInvocationTraceSchema,
  }).strip(),
  z.object({
    type: z.literal("revoked"),
    code: ThMiniAppDebugErrorCodeSchema,
    message: DebugMessageSchema,
  }).strip(),
]);
export type ThMiniAppDebugHostServerMessage = z.infer<typeof ThMiniAppDebugHostServerMessageSchema>;

export const ThMiniAppDebugTransportSchema = z.enum(["webview", "devtools", "cdp-websocket", "mcp"]);
export type ThMiniAppDebugTransport = z.infer<typeof ThMiniAppDebugTransportSchema>;

/** Additive instance/Control Plane capability. Missing or malformed data disables debugging. */
export const ThMiniAppDebugCapabilitiesSchema = z
  .object({
    protocolVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    supported: z.boolean().default(false),
    transports: z.array(ThMiniAppDebugTransportSchema).max(16).default([]),
    profiles: z.array(z.literal(TH_MINI_APP_DEBUG_PROFILE)).max(8).default([]),
    mcpTool: z.literal(TH_MINI_APP_DEBUG_MCP_TOOL).optional(),
  })
  .strip();
export type ThMiniAppDebugCapabilities = z.infer<typeof ThMiniAppDebugCapabilitiesSchema>;

/** Electron desktop bridge capability; webview/CDP fields describe local host support. */
export const DesktopThMiniAppDebugCapabilitiesSchema = z
  .object({
    protocolVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    supported: z.boolean().default(false),
    webview: z.boolean().default(false),
    devtools: z.boolean().default(false),
    cdpWebSocket: z.boolean().default(false),
    mcpTool: z.literal(TH_MINI_APP_DEBUG_MCP_TOOL).optional(),
    profile: z.literal(TH_MINI_APP_DEBUG_PROFILE).optional(),
  })
  .strip();
export type DesktopThMiniAppDebugCapabilities = z.infer<typeof DesktopThMiniAppDebugCapabilitiesSchema>;

export type ThMiniAppDebugCapabilityReason =
  | "missing"
  | "malformed"
  | "protocol-mismatch"
  | "disabled"
  | "profile-missing"
  | "transport-missing";

export type ThMiniAppDebugCapabilityQuery<T> = {
  supported: boolean;
  reason?: ThMiniAppDebugCapabilityReason;
  capability?: T;
};

export function sanitizeThMiniAppDebugCapabilities(input: unknown): ThMiniAppDebugCapabilities | undefined {
  const parsed = ThMiniAppDebugCapabilitiesSchema.safeParse(input);
  return parsed.success ? parsed.data : undefined;
}

export function queryThMiniAppDebugCapabilities(
  input: unknown,
  options: { requires?: readonly ThMiniAppDebugTransport[] } = {},
): ThMiniAppDebugCapabilityQuery<ThMiniAppDebugCapabilities> {
  if (input === undefined || input === null) return { supported: false, reason: "missing" };
  const parsed = ThMiniAppDebugCapabilitiesSchema.safeParse(input);
  if (!parsed.success) return { supported: false, reason: "malformed" };
  const capability = parsed.data;
  if (capability.protocolVersion !== TH_MINI_APP_DEBUG_PROTOCOL_VERSION) {
    return { supported: false, reason: "protocol-mismatch", capability };
  }
  if (!capability.supported) return { supported: false, reason: "disabled", capability };
  if (!capability.profiles.includes(TH_MINI_APP_DEBUG_PROFILE)) return { supported: false, reason: "profile-missing", capability };
  const required = options.requires ?? ["cdp-websocket"];
  if (required.some((transport) => !capability.transports.includes(transport))) {
    return { supported: false, reason: "transport-missing", capability };
  }
  return { supported: true, capability };
}

export function sanitizeDesktopThMiniAppDebugCapabilities(input: unknown): DesktopThMiniAppDebugCapabilities | undefined {
  const parsed = DesktopThMiniAppDebugCapabilitiesSchema.safeParse(input);
  return parsed.success ? parsed.data : undefined;
}

export function queryDesktopThMiniAppDebugCapabilities(
  input: unknown,
): ThMiniAppDebugCapabilityQuery<DesktopThMiniAppDebugCapabilities> {
  if (input === undefined || input === null) return { supported: false, reason: "missing" };
  const parsed = DesktopThMiniAppDebugCapabilitiesSchema.safeParse(input);
  if (!parsed.success) return { supported: false, reason: "malformed" };
  const capability = parsed.data;
  if (capability.protocolVersion !== TH_MINI_APP_DEBUG_PROTOCOL_VERSION) {
    return { supported: false, reason: "protocol-mismatch", capability };
  }
  if (!capability.supported) return { supported: false, reason: "disabled", capability };
  if (capability.profile !== TH_MINI_APP_DEBUG_PROFILE) return { supported: false, reason: "profile-missing", capability };
  if (!capability.webview || !capability.devtools || !capability.cdpWebSocket || capability.mcpTool !== TH_MINI_APP_DEBUG_MCP_TOOL) {
    return { supported: false, reason: "transport-missing", capability };
  }
  return { supported: true, capability };
}

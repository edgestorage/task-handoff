import { z } from "zod";
import {
  compileThMiniAppJsonSchema,
  ThMiniAppAgentToolDescriptorSchema,
  ThMiniAppAgentToolNameSchema,
  ThMiniAppJsonSchemaSchema,
  ThMiniAppSurfaceSchema,
  ThMiniAppWidgetPreferencesSchema,
} from "@task-handoff/th-mini-app-protocol";
import {
  ThMiniAppArtifactDigestSchema,
  ThMiniAppIdSchema,
  ThMiniAppStatusSchema,
  ThMiniAppRetentionSchema,
} from "./th-mini-app-internal.ts";

export { ThMiniAppWidgetPreferencesSchema };

const InstanceIdSchema = z.string().trim().min(1).max(160);
const SessionIdSchema = z.string().trim().min(1).max(160);
const AppRevisionSchema = z.number().int().positive();

export const ThMiniAppWidgetEligibilityAppSchema = z
  .object({
    appId: ThMiniAppIdSchema,
    appRevision: AppRevisionSchema,
    surfaces: z.array(ThMiniAppSurfaceSchema).min(1).max(2),
    widget: ThMiniAppWidgetPreferencesSchema.optional(),
  });
export type ThMiniAppWidgetEligibilityApp = z.infer<typeof ThMiniAppWidgetEligibilityAppSchema>;

/** Dedicated Widget projection; display metadata stays in the existing App snapshot. */
export const ThMiniAppWidgetEligibilitySchema = z
  .object({
    instanceId: InstanceIdSchema,
    revision: z.number().int().nonnegative(),
    apps: z.array(ThMiniAppWidgetEligibilityAppSchema).max(1_000),
  });
export type ThMiniAppWidgetEligibility = z.infer<typeof ThMiniAppWidgetEligibilitySchema>;

export const ThMiniAppAgentToolCatalogSchema = z
  .object({
    instanceId: InstanceIdSchema,
    appId: ThMiniAppIdSchema,
    appRevision: AppRevisionSchema,
    manifestDigest: ThMiniAppArtifactDigestSchema,
    tools: z.array(ThMiniAppAgentToolDescriptorSchema).max(128),
  });
export type ThMiniAppAgentToolCatalog = z.infer<typeof ThMiniAppAgentToolCatalogSchema>;

export const ThMiniAppSessionWidgetReferenceSchema = z
  .object({
    appId: ThMiniAppIdSchema,
    appRevision: AppRevisionSchema,
    updatedAt: z.string().datetime({ offset: true }),
  });
export type ThMiniAppSessionWidgetReference = z.infer<typeof ThMiniAppSessionWidgetReferenceSchema>;

export const ThMiniAppSessionWidgetSnapshotSchema = z
  .object({
    instanceId: InstanceIdSchema,
    sessionId: SessionIdSchema,
    revision: z.number().int().nonnegative(),
    widget: ThMiniAppSessionWidgetReferenceSchema.nullable(),
  });
export type ThMiniAppSessionWidgetSnapshot = z.infer<typeof ThMiniAppSessionWidgetSnapshotSchema>;

export const ThMiniAppSessionWidgetChangeReasonSchema = z.enum([
  "present",
  "replaced",
  "cleared",
  "revision-changed",
  "app-unavailable",
]);
export type ThMiniAppSessionWidgetChangeReason = z.infer<typeof ThMiniAppSessionWidgetChangeReasonSchema>;

export const ThMiniAppSessionWidgetChangedEventSchema = z
  .object({
    type: z.literal("th-mini-app.session-widget.changed"),
    instanceId: InstanceIdSchema,
    sessionId: SessionIdSchema,
    revision: z.number().int().nonnegative(),
    reason: ThMiniAppSessionWidgetChangeReasonSchema,
    widget: ThMiniAppSessionWidgetReferenceSchema.nullable(),
  });
export type ThMiniAppSessionWidgetChangedEvent = z.infer<typeof ThMiniAppSessionWidgetChangedEventSchema>;

export const ThMiniAppSessionWidgetChangeSchema = z
  .object({
    snapshot: ThMiniAppSessionWidgetSnapshotSchema,
    reason: ThMiniAppSessionWidgetChangeReasonSchema,
    changed: z.boolean(),
  });
export type ThMiniAppSessionWidgetChange = z.infer<typeof ThMiniAppSessionWidgetChangeSchema>;

export const ThMiniAppSessionWidgetDismissInputSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative().optional(),
  });
export type ThMiniAppSessionWidgetDismissInput = z.infer<typeof ThMiniAppSessionWidgetDismissInputSchema>;

export const ThMiniAppToolTextContentSchema = z
  .object({
    type: z.literal("text"),
    text: z.string(),
  });
export type ThMiniAppToolTextContent = z.infer<typeof ThMiniAppToolTextContentSchema>;

export const ThMiniAppToolErrorCodeSchema = z.enum([
  "AGENT_TOOL_NOT_FOUND",
  "AGENT_TOOL_READ_ONLY_MISMATCH",
  "AGENT_TOOL_UNAVAILABLE",
  "AGENT_TOOL_INPUT_INVALID",
  "AGENT_TOOL_OUTPUT_INVALID",
  "AGENT_TOOL_EXECUTION_FAILED",
  "AGENT_TOOL_TIMEOUT",
  "AGENT_TOOL_CANCELLED",
  "AGENT_TOOL_APPROVAL_DENIED",
  "AGENT_SURFACE_UNAVAILABLE",
  "AGENT_SURFACE_LOST",
]);
export type ThMiniAppToolErrorCode = z.infer<typeof ThMiniAppToolErrorCodeSchema>;

export const ThMiniAppToolStructuredErrorSchema = z
  .object({
    code: ThMiniAppToolErrorCodeSchema,
    message: z.string().trim().min(1).max(4_000),
    retryable: z.boolean().default(false),
    appId: ThMiniAppIdSchema.optional(),
    appRevision: AppRevisionSchema.optional(),
    tool: ThMiniAppAgentToolNameSchema.optional(),
  });
export type ThMiniAppToolStructuredError = z.infer<typeof ThMiniAppToolStructuredErrorSchema>;

/** MCP `tools/call` result shape used by all App tool invocations. */
export const ThMiniAppToolCallResultSchema = z
  .object({
    content: z.array(ThMiniAppToolTextContentSchema).max(32),
    structuredContent: z.unknown(),
    isError: z.boolean(),
  });
export type ThMiniAppToolCallResult = z.infer<typeof ThMiniAppToolCallResultSchema>;

export const ThMiniAppAgentAppSummarySchema = z
  .object({
    instanceId: InstanceIdSchema,
    appId: ThMiniAppIdSchema,
    storyId: SessionIdSchema.optional(),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional(),
    revision: AppRevisionSchema,
    status: ThMiniAppStatusSchema,
    retention: ThMiniAppRetentionSchema,
    source: z.enum(["local", "store"]),
    hasBackend: z.boolean(),
    surfaces: z.array(ThMiniAppSurfaceSchema).min(1).max(2).optional(),
    agentToolCount: z.number().int().nonnegative().optional(),
    updatedAt: z.string().datetime({ offset: true }),
  });
export type ThMiniAppAgentAppSummary = z.infer<typeof ThMiniAppAgentAppSummarySchema>;

const ThMiniAppAgentAppIdSchema = ThMiniAppIdSchema.describe("App id from th_mini_app_list or th_mini_app_create.");
export const ThMiniAppAgentDescribeInputSchema = z.object({ appId: ThMiniAppAgentAppIdSchema });
export const ThMiniAppAgentPresentInputSchema = z.object({ appId: ThMiniAppAgentAppIdSchema });
export const ThMiniAppAgentCallInputSchema = z
  .object({
    appId: ThMiniAppAgentAppIdSchema,
    name: ThMiniAppAgentToolNameSchema.describe("Exact tool name from th_mini_app_describe."),
    arguments: z.record(z.string(), z.unknown()).default({}).describe("Object matching that tool's inputSchema, not a JSON string. Defaults to {}."),
  });
export const ThMiniAppAgentCloseInputSchema = z.object({});

export const ThMiniAppAgentDescribeResultSchema = z
  .object({
    app: ThMiniAppAgentAppSummarySchema,
    tools: z.array(ThMiniAppAgentToolDescriptorSchema).max(128),
  });
export type ThMiniAppAgentDescribeResult = z.infer<typeof ThMiniAppAgentDescribeResultSchema>;

export const ThMiniAppAgentPresentResultSchema = z
  .object({
    appId: ThMiniAppIdSchema,
    appRevision: AppRevisionSchema,
    presented: z.boolean(),
    reason: z.string().trim().min(1).max(240).optional(),
  });
export type ThMiniAppAgentPresentResult = z.infer<typeof ThMiniAppAgentPresentResultSchema>;

export const ThMiniAppAgentCloseResultSchema = z
  .object({
    cleared: z.boolean(),
    revision: z.number().int().nonnegative(),
  });
export type ThMiniAppAgentCloseResult = z.infer<typeof ThMiniAppAgentCloseResultSchema>;

export const ThMiniAppAgentInvocationRequestEventSchema = z
  .object({
    type: z.literal("th-mini-app.agent-invocation.requested"),
    invocationId: z.string().trim().min(1).max(160),
    instanceId: InstanceIdSchema,
    sessionId: SessionIdSchema,
    appId: ThMiniAppIdSchema,
    appRevision: AppRevisionSchema,
    tool: ThMiniAppAgentToolNameSchema,
    mode: z.enum(["read", "invoke"]),
    arguments: z.record(z.string(), z.unknown()),
    expiresAt: z.string().datetime({ offset: true }),
  });
export type ThMiniAppAgentInvocationRequestEvent = z.infer<typeof ThMiniAppAgentInvocationRequestEventSchema>;

/** Cancels a frontend invocation after the agent-side caller disconnects. */
export const ThMiniAppAgentInvocationCancelledEventSchema = z
  .object({
    type: z.literal("th-mini-app.agent-invocation.cancelled"),
    invocationId: z.string().trim().min(1).max(160),
    instanceId: InstanceIdSchema,
    sessionId: SessionIdSchema,
    appId: ThMiniAppIdSchema,
    appRevision: AppRevisionSchema,
    tool: ThMiniAppAgentToolNameSchema,
  });
export type ThMiniAppAgentInvocationCancelledEvent = z.infer<typeof ThMiniAppAgentInvocationCancelledEventSchema>;

export const ThMiniAppAgentInvocationClaimInputSchema = z
  .object({
    sessionId: SessionIdSchema,
    invocationId: z.string().trim().min(1).max(160),
    appId: ThMiniAppIdSchema,
    appRevision: AppRevisionSchema,
  });
export type ThMiniAppAgentInvocationClaimInput = z.infer<typeof ThMiniAppAgentInvocationClaimInputSchema>;

export const ThMiniAppAgentInvocationClaimSchema = z
  .object({
    claimToken: z.string().trim().min(16).max(240),
    invocation: ThMiniAppAgentInvocationRequestEventSchema,
  });
export type ThMiniAppAgentInvocationClaim = z.infer<typeof ThMiniAppAgentInvocationClaimSchema>;

export const ThMiniAppAgentInvocationResultInputSchema = z
  .object({
    claimToken: z.string().trim().min(16).max(240),
    result: ThMiniAppToolCallResultSchema,
  });
export type ThMiniAppAgentInvocationResultInput = z.infer<typeof ThMiniAppAgentInvocationResultInputSchema>;

/** Safe snapshot of unclaimed frontend invocations for a mounted Widget. */
export const ThMiniAppAgentInvocationListSchema = z
  .object({
    instanceId: InstanceIdSchema,
    sessionId: SessionIdSchema,
    invocations: z.array(ThMiniAppAgentInvocationRequestEventSchema).max(64),
  });
export type ThMiniAppAgentInvocationList = z.infer<typeof ThMiniAppAgentInvocationListSchema>;

export const ThMiniAppAgentInvocationResultAcceptedSchema = z
  .object({ accepted: z.literal(true) });
export type ThMiniAppAgentInvocationResultAccepted = z.infer<typeof ThMiniAppAgentInvocationResultAcceptedSchema>;

/** Private Node Agent -> controlled-instance backend tool invocation. */
export const ThMiniAppInstanceAgentInvokeInputSchema = z
  .object({
    appId: ThMiniAppIdSchema,
    appRevision: AppRevisionSchema,
    manifestDigest: ThMiniAppArtifactDigestSchema,
    frontendDigest: ThMiniAppArtifactDigestSchema,
    backendDigest: ThMiniAppArtifactDigestSchema.optional(),
    tool: ThMiniAppAgentToolNameSchema,
    mode: z.enum(["read", "invoke"]),
    arguments: z.record(z.string(), z.unknown()),
    sessionId: SessionIdSchema.optional(),
    storyId: SessionIdSchema.optional(),
    requestId: z.string().trim().min(1).max(160),
    timeoutMs: z.number().int().positive().max(5 * 60_000).optional(),
    clientRequestId: z.string().trim().min(1).max(160).optional(),
  });
export type ThMiniAppInstanceAgentInvokeInput = z.infer<typeof ThMiniAppInstanceAgentInvokeInputSchema>;

export const ThMiniAppInstanceAgentInvokeResultSchema = ThMiniAppToolCallResultSchema;
export type ThMiniAppInstanceAgentInvokeResult = z.infer<typeof ThMiniAppInstanceAgentInvokeResultSchema>;

/** Private Node Agent -> controlled-instance cancellation of an in-flight agent invocation. */
export const ThMiniAppInstanceAgentCancelInputSchema = z
  .object({
    requestId: z.string().trim().min(1).max(160),
  });
export type ThMiniAppInstanceAgentCancelInput = z.infer<typeof ThMiniAppInstanceAgentCancelInputSchema>;

export const ThMiniAppInstanceAgentCancelResultSchema = z
  .object({ cancelled: z.boolean() });
export type ThMiniAppInstanceAgentCancelResult = z.infer<typeof ThMiniAppInstanceAgentCancelResultSchema>;

/** Host-to-frontend notification after a backend tool call completed. */
export const ThMiniAppAgentInvokedEventSchema = z
  .object({
    type: z.literal("th-mini-app.agent-invoked"),
    invocationId: z.string().trim().min(1).max(160),
    instanceId: InstanceIdSchema,
    sessionId: SessionIdSchema,
    appId: ThMiniAppIdSchema,
    appRevision: AppRevisionSchema,
    tool: ThMiniAppAgentToolNameSchema,
    annotations: z
      .object({
        readOnlyHint: z.boolean(),
        destructiveHint: z.boolean(),
        idempotentHint: z.boolean(),
        openWorldHint: z.boolean(),
      }),
    isError: z.boolean(),
  });
export type ThMiniAppAgentInvokedEvent = z.infer<typeof ThMiniAppAgentInvokedEventSchema>;

export function publicThMiniAppToolError(
  code: ThMiniAppToolErrorCode,
  message: string,
  options: Omit<ThMiniAppToolStructuredError, "code" | "message" | "retryable"> & { retryable?: boolean } = {},
): ThMiniAppToolStructuredError {
  return ThMiniAppToolStructuredErrorSchema.parse({ code, message, retryable: options.retryable === true, ...options });
}

export function thMiniAppToolErrorResult(error: ThMiniAppToolStructuredError): ThMiniAppToolCallResult {
  const parsed = ThMiniAppToolStructuredErrorSchema.parse(error);
  return ThMiniAppToolCallResultSchema.parse({
    content: [{ type: "text", text: JSON.stringify({ error: parsed }) }],
    structuredContent: { error: parsed },
    isError: true,
  });
}

export function thMiniAppToolSuccessResult(
  value: unknown,
  outputSchema?: z.infer<typeof ThMiniAppJsonSchemaSchema>,
): ThMiniAppToolCallResult {
  if (outputSchema) {
    const parsed = compileThMiniAppJsonSchema(ThMiniAppJsonSchemaSchema.parse(outputSchema)).safeParse(value);
    if (!parsed.success) {
      throw Object.assign(new Error("The TH Mini App tool result does not match its declared output schema."), {
        code: "AGENT_TOOL_OUTPUT_INVALID",
      });
    }
    value = parsed.data;
  }
  return ThMiniAppToolCallResultSchema.parse({
    content: [{ type: "text", text: JSON.stringify(value) }],
    structuredContent: value,
    isError: false,
  });
}

/** Validates an already MCP-shaped frontend result before the host returns it. */
export function validateThMiniAppToolCallResult(
  result: ThMiniAppToolCallResult,
  outputSchema: z.infer<typeof ThMiniAppJsonSchemaSchema>,
  maxOutputBytes: number,
): ThMiniAppToolCallResult {
  const parsed = ThMiniAppToolCallResultSchema.parse(result);
  if (parsed.isError) return parsed;
  const serialized = JSON.stringify(parsed.structuredContent);
  if (serialized === undefined || Buffer.byteLength(serialized, "utf8") > maxOutputBytes) {
    throw Object.assign(new Error("The TH Mini App tool result exceeds the declared output limit."), {
      code: "AGENT_TOOL_OUTPUT_INVALID",
    });
  }
  const structured = compileThMiniAppJsonSchema(ThMiniAppJsonSchemaSchema.parse(outputSchema)).safeParse(parsed.structuredContent);
  if (!structured.success) {
    throw Object.assign(new Error("The TH Mini App tool result does not match its declared output schema."), {
      code: "AGENT_TOOL_OUTPUT_INVALID",
    });
  }
  return ThMiniAppToolCallResultSchema.parse({ ...parsed, structuredContent: structured.data });
}

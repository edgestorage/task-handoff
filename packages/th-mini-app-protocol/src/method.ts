import { z } from "zod";
import {
  ThMiniAppCapabilitySchema,
  ThMiniAppClientRequestIdSchema,
  ThMiniAppIdSchema,
  ThMiniAppJsonSchemaSchema,
  ThMiniAppMethodEffectSchema,
  ThMiniAppMethodIdSchema,
  ThMiniAppRequestIdSchema,
  ThMiniAppRevisionSchema,
} from "./common.ts";
import { ThMiniAppErrorSchema, ThMiniAppProtocolError } from "./errors.ts";

export const ThMiniAppMethodDescriptorSchema = z
  .object({
    id: ThMiniAppMethodIdSchema,
    inputSchema: ThMiniAppJsonSchemaSchema,
    outputSchema: ThMiniAppJsonSchemaSchema,
    effect: ThMiniAppMethodEffectSchema,
    capabilities: z.array(ThMiniAppCapabilitySchema).max(16),
    idempotent: z.boolean(),
    timeoutMs: z.number().int().positive().max(5 * 60_000),
    maxOutputBytes: z.number().int().positive().max(16 * 1024 * 1024),
  })
  .strict();
export type ThMiniAppMethodDescriptor = z.infer<typeof ThMiniAppMethodDescriptorSchema>;

export const ThMiniAppCapabilityStatusSchema = z
  .object({
    capability: ThMiniAppCapabilitySchema,
    available: z.boolean(),
  })
  .strict();
export type ThMiniAppCapabilityStatus = z.infer<typeof ThMiniAppCapabilityStatusSchema>;

/** Public backend projection. It never includes a provider or implementation reference. */
export const ThMiniAppBackendStatusSchema = z
  .object({
    available: z.boolean(),
    methods: z.array(ThMiniAppMethodDescriptorSchema),
    capabilities: z.array(ThMiniAppCapabilityStatusSchema),
  })
  .strict();
export type ThMiniAppBackendStatus = z.infer<typeof ThMiniAppBackendStatusSchema>;

export const ThMiniAppInvokeOptionsSchema = z
  .object({
    clientRequestId: ThMiniAppClientRequestIdSchema.optional(),
    /** Advisory client deadline; the host hard limit still applies. */
    timeoutMs: z.number().int().positive().max(5 * 60_000).optional(),
  })
  .strict();
export type ThMiniAppInvokeOptions = z.infer<typeof ThMiniAppInvokeOptionsSchema>;

/** The only invoke shape accepted from an App frontend. */
export const ThMiniAppClientInvokeInputSchema = z
  .object({
    method: ThMiniAppMethodIdSchema,
    input: z.unknown(),
    options: ThMiniAppInvokeOptionsSchema.optional(),
  })
  .strict();
export type ThMiniAppClientInvokeInput = z.infer<typeof ThMiniAppClientInvokeInputSchema>;

export const ThMiniAppCancelInputSchema = z.object({ requestId: ThMiniAppRequestIdSchema }).strict();
export type ThMiniAppCancelInput = z.infer<typeof ThMiniAppCancelInputSchema>;

export const TH_MINI_APP_SDK_CHANNEL = "task-handoff.th-mini-app-sdk";
export const TH_MINI_APP_SDK_CHANNEL_VERSION = 1;

export const ThMiniAppSessionStateSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  agent: z.string(),
  status: z.string(),
  phase: z.string().optional(),
  queueCount: z.number().int().nonnegative(),
  canSend: z.boolean(),
  canSteer: z.boolean(),
  canInterrupt: z.boolean(),
});
export type ThMiniAppSessionState = z.infer<typeof ThMiniAppSessionStateSchema>;

export const ThMiniAppSessionInputSchema = z.object({
  text: z.string(),
  mode: z.enum(["insert", "append", "replace"]).default("insert"),
  focus: z.boolean().default(true),
  mentionSelf: z.boolean().default(false),
});
export type ThMiniAppSessionInput = z.output<typeof ThMiniAppSessionInputSchema>;
export type ThMiniAppSessionInputOptions = z.input<typeof ThMiniAppSessionInputSchema>;

export const ThMiniAppSessionMessageSchema = z.object({
  text: z.string().trim().min(1),
  mode: z.enum(["auto", "queue", "steer", "immediate"]).default("auto"),
});
export type ThMiniAppSessionMessage = z.infer<typeof ThMiniAppSessionMessageSchema>;
export const ThMiniAppSessionResultSchema = z.object({
  action: z.enum(["send", "queue", "steer"]),
  messageId: z.string().optional(),
  queueId: z.string().optional(),
});
export type ThMiniAppSessionResult = z.infer<typeof ThMiniAppSessionResultSchema>;

const sessionRequest = z.object({
  channel: z.literal(TH_MINI_APP_SDK_CHANNEL),
  version: z.literal(TH_MINI_APP_SDK_CHANNEL_VERSION),
  type: z.literal("request"),
  requestId: ThMiniAppRequestIdSchema,
});

export const ThMiniAppSdkRequestSchema = z.discriminatedUnion("operation", [
  sessionRequest.extend({ operation: z.literal("session.getState"), payload: z.object({}) }),
  sessionRequest.extend({ operation: z.literal("session.setInput"), payload: ThMiniAppSessionInputSchema }),
  sessionRequest.extend({ operation: z.literal("session.sendMessage"), payload: ThMiniAppSessionMessageSchema }),
  z
    .object({
      channel: z.literal(TH_MINI_APP_SDK_CHANNEL),
      version: z.literal(TH_MINI_APP_SDK_CHANNEL_VERSION),
      type: z.literal("request"),
      requestId: ThMiniAppRequestIdSchema,
      operation: z.literal("backend.invoke"),
      payload: ThMiniAppClientInvokeInputSchema,
    })
    .strict(),
  z
    .object({
      channel: z.literal(TH_MINI_APP_SDK_CHANNEL),
      version: z.literal(TH_MINI_APP_SDK_CHANNEL_VERSION),
      type: z.literal("request"),
      requestId: ThMiniAppRequestIdSchema,
      operation: z.literal("backend.cancel"),
      payload: ThMiniAppCancelInputSchema,
    })
    .strict(),
  z
    .object({
      channel: z.literal(TH_MINI_APP_SDK_CHANNEL),
      version: z.literal(TH_MINI_APP_SDK_CHANNEL_VERSION),
      type: z.literal("request"),
      requestId: ThMiniAppRequestIdSchema,
      operation: z.literal("backend.catalog"),
      payload: z.object({}).strict(),
    })
    .strict(),
]);
export type ThMiniAppSdkRequest = z.infer<typeof ThMiniAppSdkRequestSchema>;

export const ThMiniAppSdkResponseSchema = z.discriminatedUnion("ok", [
  z
    .object({
      channel: z.literal(TH_MINI_APP_SDK_CHANNEL),
      version: z.literal(TH_MINI_APP_SDK_CHANNEL_VERSION),
      type: z.literal("response"),
      requestId: ThMiniAppRequestIdSchema,
      ok: z.literal(true),
      result: z.unknown(),
    })
    .strict(),
  z
    .object({
      channel: z.literal(TH_MINI_APP_SDK_CHANNEL),
      version: z.literal(TH_MINI_APP_SDK_CHANNEL_VERSION),
      type: z.literal("response"),
      requestId: ThMiniAppRequestIdSchema,
      ok: z.literal(false),
      error: ThMiniAppErrorSchema,
    })
    .strict(),
]);
export type ThMiniAppSdkResponse = z.infer<typeof ThMiniAppSdkResponseSchema>;

export const ThMiniAppHostInvokeRequestSchema = z
  .object({
    requestId: ThMiniAppRequestIdSchema,
    appId: ThMiniAppIdSchema,
    revision: ThMiniAppRevisionSchema,
    method: ThMiniAppMethodIdSchema,
    input: z.unknown(),
    clientRequestId: ThMiniAppClientRequestIdSchema.optional(),
    timeoutMs: z.number().int().positive().max(5 * 60_000).optional(),
  })
  .strict();
export type ThMiniAppHostInvokeRequest = z.infer<typeof ThMiniAppHostInvokeRequestSchema>;

export const ThMiniAppInvokeSuccessSchema = z
  .object({
    ok: z.literal(true),
    requestId: ThMiniAppRequestIdSchema,
    method: ThMiniAppMethodIdSchema,
    result: z.unknown(),
    replayed: z.boolean().default(false),
  })
  .strict();
export type ThMiniAppInvokeSuccess = z.infer<typeof ThMiniAppInvokeSuccessSchema>;

export const ThMiniAppInvokeFailureSchema = z
  .object({
    ok: z.literal(false),
    requestId: ThMiniAppRequestIdSchema,
    method: ThMiniAppMethodIdSchema.optional(),
    error: ThMiniAppErrorSchema,
  })
  .strict();
export type ThMiniAppInvokeFailure = z.infer<typeof ThMiniAppInvokeFailureSchema>;

export const ThMiniAppInvokeOutcomeSchema = z.discriminatedUnion("ok", [
  ThMiniAppInvokeSuccessSchema,
  ThMiniAppInvokeFailureSchema,
]);
export type ThMiniAppInvokeOutcome = z.infer<typeof ThMiniAppInvokeOutcomeSchema>;

export function requireInvokableMethod(methods: readonly ThMiniAppMethodDescriptor[], methodId: string) {
  const method = methods.find((candidate) => candidate.id === methodId);
  if (!method) {
    throw new ThMiniAppProtocolError("method_not_found", `TH App method ${methodId} is not declared.`);
  }
  return method;
}

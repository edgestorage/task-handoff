import { z } from "zod";
import {
  MiniAppCapabilitySchema,
  MiniAppClientRequestIdSchema,
  MiniAppIdSchema,
  MiniAppJsonSchemaSchema,
  MiniAppMethodEffectSchema,
  MiniAppMethodIdSchema,
  MiniAppRequestIdSchema,
  MiniAppRevisionSchema,
} from "./common.ts";
import { MiniAppErrorSchema, MiniAppProtocolError } from "./errors.ts";

export const MiniAppMethodDescriptorSchema = z
  .object({
    id: MiniAppMethodIdSchema,
    inputSchema: MiniAppJsonSchemaSchema,
    outputSchema: MiniAppJsonSchemaSchema,
    effect: MiniAppMethodEffectSchema,
    capabilities: z.array(MiniAppCapabilitySchema).max(16),
    idempotent: z.boolean(),
    timeoutMs: z.number().int().positive().max(5 * 60_000),
    maxOutputBytes: z.number().int().positive().max(16 * 1024 * 1024),
  })
  .strict();
export type MiniAppMethodDescriptor = z.infer<typeof MiniAppMethodDescriptorSchema>;

export const MiniAppCapabilityStatusSchema = z
  .object({
    capability: MiniAppCapabilitySchema,
    available: z.boolean(),
  })
  .strict();
export type MiniAppCapabilityStatus = z.infer<typeof MiniAppCapabilityStatusSchema>;

/** Public backend projection. It never includes a provider or implementation reference. */
export const MiniAppBackendStatusSchema = z
  .object({
    available: z.boolean(),
    methods: z.array(MiniAppMethodDescriptorSchema),
    capabilities: z.array(MiniAppCapabilityStatusSchema),
  })
  .strict();
export type MiniAppBackendStatus = z.infer<typeof MiniAppBackendStatusSchema>;

export const MiniAppInvokeOptionsSchema = z
  .object({
    clientRequestId: MiniAppClientRequestIdSchema.optional(),
    /** Advisory client deadline; the host hard limit still applies. */
    timeoutMs: z.number().int().positive().max(5 * 60_000).optional(),
  })
  .strict();
export type MiniAppInvokeOptions = z.infer<typeof MiniAppInvokeOptionsSchema>;

/** The only invoke shape accepted from an App frontend. */
export const MiniAppClientInvokeInputSchema = z
  .object({
    method: MiniAppMethodIdSchema,
    input: z.unknown(),
    options: MiniAppInvokeOptionsSchema.optional(),
  })
  .strict();
export type MiniAppClientInvokeInput = z.infer<typeof MiniAppClientInvokeInputSchema>;

export const MiniAppCancelInputSchema = z.object({ requestId: MiniAppRequestIdSchema }).strict();
export type MiniAppCancelInput = z.infer<typeof MiniAppCancelInputSchema>;

export const MINI_APP_SDK_CHANNEL = "task-handoff.mini-app-sdk";
export const MINI_APP_SDK_CHANNEL_VERSION = 1;

export const MiniAppSdkRequestSchema = z.discriminatedUnion("operation", [
  z
    .object({
      channel: z.literal(MINI_APP_SDK_CHANNEL),
      version: z.literal(MINI_APP_SDK_CHANNEL_VERSION),
      type: z.literal("request"),
      requestId: MiniAppRequestIdSchema,
      operation: z.literal("backend.invoke"),
      payload: MiniAppClientInvokeInputSchema,
    })
    .strict(),
  z
    .object({
      channel: z.literal(MINI_APP_SDK_CHANNEL),
      version: z.literal(MINI_APP_SDK_CHANNEL_VERSION),
      type: z.literal("request"),
      requestId: MiniAppRequestIdSchema,
      operation: z.literal("backend.cancel"),
      payload: MiniAppCancelInputSchema,
    })
    .strict(),
  z
    .object({
      channel: z.literal(MINI_APP_SDK_CHANNEL),
      version: z.literal(MINI_APP_SDK_CHANNEL_VERSION),
      type: z.literal("request"),
      requestId: MiniAppRequestIdSchema,
      operation: z.literal("backend.catalog"),
      payload: z.object({}).strict(),
    })
    .strict(),
]);
export type MiniAppSdkRequest = z.infer<typeof MiniAppSdkRequestSchema>;

export const MiniAppSdkResponseSchema = z.discriminatedUnion("ok", [
  z
    .object({
      channel: z.literal(MINI_APP_SDK_CHANNEL),
      version: z.literal(MINI_APP_SDK_CHANNEL_VERSION),
      type: z.literal("response"),
      requestId: MiniAppRequestIdSchema,
      ok: z.literal(true),
      result: z.unknown(),
    })
    .strict(),
  z
    .object({
      channel: z.literal(MINI_APP_SDK_CHANNEL),
      version: z.literal(MINI_APP_SDK_CHANNEL_VERSION),
      type: z.literal("response"),
      requestId: MiniAppRequestIdSchema,
      ok: z.literal(false),
      error: MiniAppErrorSchema,
    })
    .strict(),
]);
export type MiniAppSdkResponse = z.infer<typeof MiniAppSdkResponseSchema>;

export const MiniAppHostInvokeRequestSchema = z
  .object({
    requestId: MiniAppRequestIdSchema,
    appId: MiniAppIdSchema,
    revision: MiniAppRevisionSchema,
    method: MiniAppMethodIdSchema,
    input: z.unknown(),
    clientRequestId: MiniAppClientRequestIdSchema.optional(),
    timeoutMs: z.number().int().positive().max(5 * 60_000).optional(),
  })
  .strict();
export type MiniAppHostInvokeRequest = z.infer<typeof MiniAppHostInvokeRequestSchema>;

export const MiniAppInvokeSuccessSchema = z
  .object({
    ok: z.literal(true),
    requestId: MiniAppRequestIdSchema,
    method: MiniAppMethodIdSchema,
    result: z.unknown(),
    replayed: z.boolean().default(false),
  })
  .strict();
export type MiniAppInvokeSuccess = z.infer<typeof MiniAppInvokeSuccessSchema>;

export const MiniAppInvokeFailureSchema = z
  .object({
    ok: z.literal(false),
    requestId: MiniAppRequestIdSchema,
    method: MiniAppMethodIdSchema.optional(),
    error: MiniAppErrorSchema,
  })
  .strict();
export type MiniAppInvokeFailure = z.infer<typeof MiniAppInvokeFailureSchema>;

export const MiniAppInvokeOutcomeSchema = z.discriminatedUnion("ok", [
  MiniAppInvokeSuccessSchema,
  MiniAppInvokeFailureSchema,
]);
export type MiniAppInvokeOutcome = z.infer<typeof MiniAppInvokeOutcomeSchema>;

export function requireInvokableMethod(methods: readonly MiniAppMethodDescriptor[], methodId: string) {
  const method = methods.find((candidate) => candidate.id === methodId);
  if (!method) {
    throw new MiniAppProtocolError("method_not_found", `Mini-app method ${methodId} is not declared.`);
  }
  return method;
}

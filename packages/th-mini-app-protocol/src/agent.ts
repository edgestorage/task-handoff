import { z } from "zod";
import { TH_MINI_APP_SDK_CHANNEL, TH_MINI_APP_SDK_CHANNEL_VERSION } from "./method.ts";

export const TH_MINI_APP_AGENT_CHANNEL = TH_MINI_APP_SDK_CHANNEL;
export const TH_MINI_APP_AGENT_CHANNEL_VERSION = TH_MINI_APP_SDK_CHANNEL_VERSION;

export const ThMiniAppAgentResultContentSchema = z
  .object({
    type: z.literal("text"),
    text: z.string(),
  })
  .strict();

export const ThMiniAppAgentFrontendResultSchema = z
  .object({
    content: z.array(ThMiniAppAgentResultContentSchema).max(32),
    structuredContent: z.unknown(),
    isError: z.boolean(),
  })
  .strict();
export type ThMiniAppAgentFrontendResult = z.infer<typeof ThMiniAppAgentFrontendResultSchema>;

export const ThMiniAppAgentHostInvokeMessageSchema = z
  .object({
    channel: z.literal(TH_MINI_APP_AGENT_CHANNEL),
    version: z.literal(TH_MINI_APP_AGENT_CHANNEL_VERSION),
    type: z.literal("agent.invoke"),
    requestId: z.string().trim().min(1).max(160),
    tool: z.string().trim().min(1).max(128),
    arguments: z.record(z.string(), z.unknown()),
  })
  .strict();
export type ThMiniAppAgentHostInvokeMessage = z.infer<typeof ThMiniAppAgentHostInvokeMessageSchema>;

export const ThMiniAppAgentHostInvokedMessageSchema = z
  .object({
    channel: z.literal(TH_MINI_APP_AGENT_CHANNEL),
    version: z.literal(TH_MINI_APP_AGENT_CHANNEL_VERSION),
    type: z.literal("agent.invoked"),
    invocationId: z.string().trim().min(1).max(160),
    tool: z.string().trim().min(1).max(128),
    annotations: z
      .object({
        readOnlyHint: z.boolean(),
        destructiveHint: z.boolean(),
        idempotentHint: z.boolean(),
        openWorldHint: z.boolean(),
      })
      .strict(),
    isError: z.boolean(),
  })
  .strict();
export type ThMiniAppAgentHostInvokedMessage = z.infer<typeof ThMiniAppAgentHostInvokedMessageSchema>;

export const ThMiniAppAgentHostCancelMessageSchema = z
  .object({
    channel: z.literal(TH_MINI_APP_AGENT_CHANNEL),
    version: z.literal(TH_MINI_APP_AGENT_CHANNEL_VERSION),
    type: z.literal("agent.cancel"),
    requestId: z.string().trim().min(1).max(160),
  })
  .strict();
export type ThMiniAppAgentHostCancelMessage = z.infer<typeof ThMiniAppAgentHostCancelMessageSchema>;

export const ThMiniAppAgentFrontendResponseSchema = z.discriminatedUnion("ok", [
  z
    .object({
      channel: z.literal(TH_MINI_APP_AGENT_CHANNEL),
      version: z.literal(TH_MINI_APP_AGENT_CHANNEL_VERSION),
      type: z.literal("agent.response"),
      requestId: z.string().trim().min(1).max(160),
      ok: z.literal(true),
      result: ThMiniAppAgentFrontendResultSchema,
    })
    .strict(),
  z
    .object({
      channel: z.literal(TH_MINI_APP_AGENT_CHANNEL),
      version: z.literal(TH_MINI_APP_AGENT_CHANNEL_VERSION),
      type: z.literal("agent.response"),
      requestId: z.string().trim().min(1).max(160),
      ok: z.literal(false),
      error: z
        .object({
          code: z.string().trim().min(1).max(80),
          message: z.string().trim().min(1).max(4_000),
        })
        .strict(),
    })
    .strict(),
]);
export type ThMiniAppAgentFrontendResponse = z.infer<typeof ThMiniAppAgentFrontendResponseSchema>;

export function isThMiniAppAgentHostMessage(value: unknown): value is ThMiniAppAgentHostInvokeMessage | ThMiniAppAgentHostInvokedMessage | ThMiniAppAgentHostCancelMessage {
  return ThMiniAppAgentHostInvokeMessageSchema.safeParse(value).success
    || ThMiniAppAgentHostInvokedMessageSchema.safeParse(value).success
    || ThMiniAppAgentHostCancelMessageSchema.safeParse(value).success;
}

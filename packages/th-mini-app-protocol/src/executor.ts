import { z } from "zod";
import {
  TH_MINI_APP_BACKEND_ABI_VERSION,
  TH_MINI_APP_MAX_INPUT_BYTES,
  TH_MINI_APP_MAX_OUTPUT_BYTES,
  ThMiniAppCapabilitySchema,
  ThMiniAppIdSchema,
  ThMiniAppMethodIdSchema,
  ThMiniAppPackagePathSchema,
  ThMiniAppRequestIdSchema,
  ThMiniAppRevisionSchema,
} from "./common.ts";
import { ThMiniAppErrorSchema } from "./errors.ts";

export const TH_MINI_APP_EXECUTOR_MAX_FRAME_BYTES = TH_MINI_APP_MAX_OUTPUT_BYTES + 64 * 1024;

export const ThMiniAppExecutorLimitsSchema = z
  .object({
    timeoutMs: z.number().int().positive().max(5 * 60_000),
    maxOutputBytes: z.number().int().positive().max(TH_MINI_APP_MAX_OUTPUT_BYTES),
    maxInputBytes: z.number().int().positive().max(TH_MINI_APP_MAX_INPUT_BYTES),
  })
  .strict();
export type ThMiniAppExecutorLimits = z.infer<typeof ThMiniAppExecutorLimitsSchema>;

export const ThMiniAppExecutorInvokeFrameSchema = z
  .object({
    type: z.literal("invoke"),
    abiVersion: z.literal(TH_MINI_APP_BACKEND_ABI_VERSION),
    requestId: ThMiniAppRequestIdSchema,
    appId: ThMiniAppIdSchema,
    revision: ThMiniAppRevisionSchema,
    method: ThMiniAppMethodIdSchema,
    input: z.unknown(),
    capabilities: z.array(ThMiniAppCapabilitySchema).max(16),
    limits: ThMiniAppExecutorLimitsSchema,
  })
  .strict();
export type ThMiniAppExecutorInvokeFrame = z.infer<typeof ThMiniAppExecutorInvokeFrameSchema>;

export const ThMiniAppHostCallOperationSchema = z.enum([
  "fs.readFile",
  "fs.writeFile",
  "fs.readdir",
  "fs.stat",
  "fs.remove",
  "fs.mkdir",
  "fs.rename",
  "storage.get",
  "storage.set",
  "storage.delete",
  "storage.keys",
  "http.fetch",
  "ai.sessions.list",
  "ai.sessions.read",
  "ai.sessions.turns.read",
  "ai.sessions.create",
]);
export type ThMiniAppHostCallOperation = z.infer<typeof ThMiniAppHostCallOperationSchema>;

/**
 * `app` is a built-in read-only package view, not a grantable App capability.
 * `storage` is also the capability used for the virtual /data directory.
 */
export const ThMiniAppHostCallCapabilitySchema = z.union([ThMiniAppCapabilitySchema, z.literal("app")]);
export type ThMiniAppHostCallCapability = z.infer<typeof ThMiniAppHostCallCapabilitySchema>;

export const ThMiniAppHostCallFrameSchema = z
  .object({
    type: z.literal("host-call"),
    abiVersion: z.literal(TH_MINI_APP_BACKEND_ABI_VERSION),
    requestId: ThMiniAppRequestIdSchema,
    callId: z.string().trim().min(1).max(160),
    capability: ThMiniAppHostCallCapabilitySchema,
    operation: ThMiniAppHostCallOperationSchema,
    input: z.unknown(),
  })
  .strict();
export type ThMiniAppHostCallFrame = z.infer<typeof ThMiniAppHostCallFrameSchema>;

export const ThMiniAppHostResultFrameSchema = z
  .object({
    type: z.literal("host-result"),
    abiVersion: z.literal(TH_MINI_APP_BACKEND_ABI_VERSION),
    requestId: ThMiniAppRequestIdSchema,
    callId: z.string().trim().min(1).max(160),
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: ThMiniAppErrorSchema.optional(),
  })
  .strict()
  .superRefine((frame, context) => {
    if (frame.ok && frame.error) context.addIssue({ code: "custom", message: "Successful host results cannot contain an error.", path: ["error"] });
    if (!frame.ok && !frame.error) context.addIssue({ code: "custom", message: "Failed host results must contain an error.", path: ["error"] });
  });
export type ThMiniAppHostResultFrame = z.infer<typeof ThMiniAppHostResultFrameSchema>;

export const ThMiniAppExecutorResultFrameSchema = z
  .object({
    type: z.literal("result"),
    abiVersion: z.literal(TH_MINI_APP_BACKEND_ABI_VERSION),
    requestId: ThMiniAppRequestIdSchema,
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: ThMiniAppErrorSchema.optional(),
  })
  .strict()
  .superRefine((frame, context) => {
    if (frame.ok && frame.error) context.addIssue({ code: "custom", message: "Successful executor results cannot contain an error.", path: ["error"] });
    if (!frame.ok && !frame.error) context.addIssue({ code: "custom", message: "Failed executor results must contain an error.", path: ["error"] });
  });
export type ThMiniAppExecutorResultFrame = z.infer<typeof ThMiniAppExecutorResultFrameSchema>;

export const ThMiniAppExecutorCancelFrameSchema = z
  .object({
    type: z.literal("cancel"),
    abiVersion: z.literal(TH_MINI_APP_BACKEND_ABI_VERSION),
    requestId: ThMiniAppRequestIdSchema,
  })
  .strict();
export type ThMiniAppExecutorCancelFrame = z.infer<typeof ThMiniAppExecutorCancelFrameSchema>;

export const ThMiniAppExecutorFrameSchema = z.discriminatedUnion("type", [
  ThMiniAppExecutorInvokeFrameSchema,
  ThMiniAppHostCallFrameSchema,
  ThMiniAppHostResultFrameSchema,
  ThMiniAppExecutorResultFrameSchema,
  ThMiniAppExecutorCancelFrameSchema,
]);
export type ThMiniAppExecutorFrame = z.infer<typeof ThMiniAppExecutorFrameSchema>;

export const ThMiniAppVirtualPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .refine((value) => value === "/app" || value.startsWith("/app/") || value === "/workspace" || value.startsWith("/workspace/") || value === "/instance" || value.startsWith("/instance/") || value === "/data" || value.startsWith("/data/"), "Path must use /app, /workspace, /instance, or /data.");

export const ThMiniAppReadFileInputSchema = z
  .object({
    path: ThMiniAppVirtualPathSchema,
    encoding: z.enum(["utf8", "base64"]).default("utf8"),
  })
  .strict();
export type ThMiniAppReadFileInput = z.infer<typeof ThMiniAppReadFileInputSchema>;

export const ThMiniAppReadFileResultSchema = z
  .object({
    path: z.string().min(1).max(4096),
    encoding: ThMiniAppReadFileInputSchema.shape.encoding,
    content: z.string(),
    sizeBytes: z.number().int().nonnegative(),
  })
  .strict();
export type ThMiniAppReadFileResult = z.infer<typeof ThMiniAppReadFileResultSchema>;

export const ThMiniAppWriteFileInputSchema = z
  .object({
    path: ThMiniAppVirtualPathSchema,
    content: z.string(),
    encoding: z.enum(["utf8", "base64"]).default("utf8"),
  })
  .strict();
export type ThMiniAppWriteFileInput = z.infer<typeof ThMiniAppWriteFileInputSchema>;

export const ThMiniAppDirectoryPathInputSchema = z.object({ path: ThMiniAppVirtualPathSchema }).strict();
export type ThMiniAppDirectoryPathInput = z.infer<typeof ThMiniAppDirectoryPathInputSchema>;

export const ThMiniAppStatResultSchema = z
  .object({
    path: z.string().min(1).max(4096),
    type: z.enum(["file", "directory"]),
    sizeBytes: z.number().int().nonnegative(),
  })
  .strict();
export type ThMiniAppStatResult = z.infer<typeof ThMiniAppStatResultSchema>;

export const ThMiniAppDirectoryEntrySchema = z
  .object({
    name: z.string().min(1).max(255),
    type: z.enum(["file", "directory"]),
    sizeBytes: z.number().int().nonnegative(),
  })
  .strict();
export type ThMiniAppDirectoryEntry = z.infer<typeof ThMiniAppDirectoryEntrySchema>;

export const ThMiniAppMkdirInputSchema = z
  .object({
    path: ThMiniAppVirtualPathSchema,
    recursive: z.boolean().default(false),
  })
  .strict();
export type ThMiniAppMkdirInput = z.infer<typeof ThMiniAppMkdirInputSchema>;

export const ThMiniAppRenameInputSchema = z
  .object({
    from: ThMiniAppVirtualPathSchema,
    to: ThMiniAppVirtualPathSchema,
  })
  .strict();
export type ThMiniAppRenameInput = z.infer<typeof ThMiniAppRenameInputSchema>;

export const ThMiniAppStorageKeySchema = z.string().trim().min(1).max(240).regex(/^[A-Za-z0-9._:-]+$/);
export const ThMiniAppStorageGetInputSchema = z.object({ key: ThMiniAppStorageKeySchema }).strict();
export const ThMiniAppStorageSetInputSchema = z.object({ key: ThMiniAppStorageKeySchema, value: z.unknown() }).strict();
export const ThMiniAppStorageDeleteInputSchema = z.object({ key: ThMiniAppStorageKeySchema }).strict();
export const ThMiniAppStorageKeysInputSchema = z.object({}).strict();

export const ThMiniAppHttpFetchInputSchema = z
  .object({
    url: z.string().url().max(4096),
    method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]).default("GET"),
    headers: z.record(z.string().max(160), z.string().max(4096)).default({}),
    body: z.string().max(1024 * 1024).optional(),
    timeoutMs: z.number().int().positive().max(60_000).default(15_000),
  })
  .strict();
export type ThMiniAppHttpFetchInput = z.infer<typeof ThMiniAppHttpFetchInputSchema>;

export const ThMiniAppHttpFetchResultSchema = z
  .object({
    status: z.number().int().min(100).max(599),
    headers: z.record(z.string(), z.string()),
    body: z.string(),
    sizeBytes: z.number().int().nonnegative(),
  })
  .strict();
export type ThMiniAppHttpFetchResult = z.infer<typeof ThMiniAppHttpFetchResultSchema>;

export const ThMiniAppAiSessionListInputSchema = z
  .object({
    page: z.number().int().min(1).max(500).default(1),
    pageSize: z.number().int().min(1).max(100).default(20),
  })
  .strict();
export const ThMiniAppAiSessionReadInputSchema = z.object({ sessionId: z.string().trim().min(1).max(160) }).strict();
export const ThMiniAppAiSessionTurnReadInputSchema = z
  .object({
    sessionId: z.string().trim().min(1).max(160),
    turnId: z.string().trim().min(1).max(240),
    page: z.number().int().min(1).max(500).default(1),
    pageSize: z.number().int().min(1).max(100).default(50),
  })
  .strict();
export const ThMiniAppAiSessionCreateInputSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(160),
    message: z.string().trim().min(1).max(20_000),
  })
  .strict();

export const ThMiniAppHostCallInputSchemas = {
  "fs.readFile": ThMiniAppReadFileInputSchema,
  "fs.writeFile": ThMiniAppWriteFileInputSchema,
  "fs.readdir": ThMiniAppDirectoryPathInputSchema,
  "fs.stat": ThMiniAppDirectoryPathInputSchema,
  "fs.remove": ThMiniAppDirectoryPathInputSchema,
  "fs.mkdir": ThMiniAppMkdirInputSchema,
  "fs.rename": ThMiniAppRenameInputSchema,
  "storage.get": ThMiniAppStorageGetInputSchema,
  "storage.set": ThMiniAppStorageSetInputSchema,
  "storage.delete": ThMiniAppStorageDeleteInputSchema,
  "storage.keys": ThMiniAppStorageKeysInputSchema,
  "http.fetch": ThMiniAppHttpFetchInputSchema,
  "ai.sessions.list": ThMiniAppAiSessionListInputSchema,
  "ai.sessions.read": ThMiniAppAiSessionReadInputSchema,
  "ai.sessions.turns.read": ThMiniAppAiSessionTurnReadInputSchema,
  "ai.sessions.create": ThMiniAppAiSessionCreateInputSchema,
} as const satisfies Record<ThMiniAppHostCallOperation, z.ZodType>;

export function serializeThMiniAppExecutorFrame(frame: ThMiniAppExecutorFrame): string {
  return `${JSON.stringify(ThMiniAppExecutorFrameSchema.parse(frame))}\n`;
}

export function parseThMiniAppExecutorFrame(value: unknown): ThMiniAppExecutorFrame {
  if (typeof value === "string") {
    if (Buffer.byteLength(value, "utf8") > TH_MINI_APP_EXECUTOR_MAX_FRAME_BYTES) {
      throw new Error("Executor frame exceeds the maximum size.");
    }
    return ThMiniAppExecutorFrameSchema.parse(JSON.parse(value));
  }
  return ThMiniAppExecutorFrameSchema.parse(value);
}

export const TH_MINI_APP_APP_VIRTUAL_ROOT = "/app";
export const TH_MINI_APP_WORKSPACE_VIRTUAL_ROOT = "/workspace";
export const TH_MINI_APP_INSTANCE_VIRTUAL_ROOT = "/instance";
export const TH_MINI_APP_DATA_VIRTUAL_ROOT = "/data";
export const TH_MINI_APP_BACKEND_ENTRY = "index.js" satisfies string;

export { ThMiniAppPackagePathSchema };

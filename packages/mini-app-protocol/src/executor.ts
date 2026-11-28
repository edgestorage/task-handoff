import { z } from "zod";
import {
  MINI_APP_BACKEND_ABI_VERSION,
  MINI_APP_MAX_INPUT_BYTES,
  MINI_APP_MAX_OUTPUT_BYTES,
  MiniAppCapabilitySchema,
  MiniAppIdSchema,
  MiniAppMethodIdSchema,
  MiniAppPackagePathSchema,
  MiniAppRequestIdSchema,
  MiniAppRevisionSchema,
} from "./common.ts";
import { MiniAppErrorSchema } from "./errors.ts";

export const MINI_APP_EXECUTOR_MAX_FRAME_BYTES = MINI_APP_MAX_OUTPUT_BYTES + 64 * 1024;

export const MiniAppExecutorLimitsSchema = z
  .object({
    timeoutMs: z.number().int().positive().max(5 * 60_000),
    maxOutputBytes: z.number().int().positive().max(MINI_APP_MAX_OUTPUT_BYTES),
    maxInputBytes: z.number().int().positive().max(MINI_APP_MAX_INPUT_BYTES),
  })
  .strict();
export type MiniAppExecutorLimits = z.infer<typeof MiniAppExecutorLimitsSchema>;

export const MiniAppExecutorInvokeFrameSchema = z
  .object({
    type: z.literal("invoke"),
    abiVersion: z.literal(MINI_APP_BACKEND_ABI_VERSION),
    requestId: MiniAppRequestIdSchema,
    appId: MiniAppIdSchema,
    revision: MiniAppRevisionSchema,
    method: MiniAppMethodIdSchema,
    input: z.unknown(),
    capabilities: z.array(MiniAppCapabilitySchema).max(16),
    limits: MiniAppExecutorLimitsSchema,
  })
  .strict();
export type MiniAppExecutorInvokeFrame = z.infer<typeof MiniAppExecutorInvokeFrameSchema>;

export const MiniAppHostCallOperationSchema = z.enum([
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
export type MiniAppHostCallOperation = z.infer<typeof MiniAppHostCallOperationSchema>;

/**
 * `app` is a built-in read-only package view, not a grantable App capability.
 * `storage` is also the capability used for the virtual /data directory.
 */
export const MiniAppHostCallCapabilitySchema = z.union([MiniAppCapabilitySchema, z.literal("app")]);
export type MiniAppHostCallCapability = z.infer<typeof MiniAppHostCallCapabilitySchema>;

export const MiniAppHostCallFrameSchema = z
  .object({
    type: z.literal("host-call"),
    abiVersion: z.literal(MINI_APP_BACKEND_ABI_VERSION),
    requestId: MiniAppRequestIdSchema,
    callId: z.string().trim().min(1).max(160),
    capability: MiniAppHostCallCapabilitySchema,
    operation: MiniAppHostCallOperationSchema,
    input: z.unknown(),
  })
  .strict();
export type MiniAppHostCallFrame = z.infer<typeof MiniAppHostCallFrameSchema>;

export const MiniAppHostResultFrameSchema = z
  .object({
    type: z.literal("host-result"),
    abiVersion: z.literal(MINI_APP_BACKEND_ABI_VERSION),
    requestId: MiniAppRequestIdSchema,
    callId: z.string().trim().min(1).max(160),
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: MiniAppErrorSchema.optional(),
  })
  .strict()
  .superRefine((frame, context) => {
    if (frame.ok && frame.error) context.addIssue({ code: "custom", message: "Successful host results cannot contain an error.", path: ["error"] });
    if (!frame.ok && !frame.error) context.addIssue({ code: "custom", message: "Failed host results must contain an error.", path: ["error"] });
  });
export type MiniAppHostResultFrame = z.infer<typeof MiniAppHostResultFrameSchema>;

export const MiniAppExecutorResultFrameSchema = z
  .object({
    type: z.literal("result"),
    abiVersion: z.literal(MINI_APP_BACKEND_ABI_VERSION),
    requestId: MiniAppRequestIdSchema,
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: MiniAppErrorSchema.optional(),
  })
  .strict()
  .superRefine((frame, context) => {
    if (frame.ok && frame.error) context.addIssue({ code: "custom", message: "Successful executor results cannot contain an error.", path: ["error"] });
    if (!frame.ok && !frame.error) context.addIssue({ code: "custom", message: "Failed executor results must contain an error.", path: ["error"] });
  });
export type MiniAppExecutorResultFrame = z.infer<typeof MiniAppExecutorResultFrameSchema>;

export const MiniAppExecutorCancelFrameSchema = z
  .object({
    type: z.literal("cancel"),
    abiVersion: z.literal(MINI_APP_BACKEND_ABI_VERSION),
    requestId: MiniAppRequestIdSchema,
  })
  .strict();
export type MiniAppExecutorCancelFrame = z.infer<typeof MiniAppExecutorCancelFrameSchema>;

export const MiniAppExecutorFrameSchema = z.discriminatedUnion("type", [
  MiniAppExecutorInvokeFrameSchema,
  MiniAppHostCallFrameSchema,
  MiniAppHostResultFrameSchema,
  MiniAppExecutorResultFrameSchema,
  MiniAppExecutorCancelFrameSchema,
]);
export type MiniAppExecutorFrame = z.infer<typeof MiniAppExecutorFrameSchema>;

export const MiniAppVirtualPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .refine((value) => value === "/app" || value.startsWith("/app/") || value === "/workspace" || value.startsWith("/workspace/") || value === "/data" || value.startsWith("/data/"), "Path must use /app, /workspace, or /data.");

export const MiniAppReadFileInputSchema = z
  .object({
    path: MiniAppVirtualPathSchema,
    encoding: z.enum(["utf8", "base64"]).default("utf8"),
  })
  .strict();
export type MiniAppReadFileInput = z.infer<typeof MiniAppReadFileInputSchema>;

export const MiniAppReadFileResultSchema = z
  .object({
    path: z.string().min(1).max(4096),
    encoding: MiniAppReadFileInputSchema.shape.encoding,
    content: z.string(),
    sizeBytes: z.number().int().nonnegative(),
  })
  .strict();
export type MiniAppReadFileResult = z.infer<typeof MiniAppReadFileResultSchema>;

export const MiniAppWriteFileInputSchema = z
  .object({
    path: MiniAppVirtualPathSchema,
    content: z.string(),
    encoding: z.enum(["utf8", "base64"]).default("utf8"),
  })
  .strict();
export type MiniAppWriteFileInput = z.infer<typeof MiniAppWriteFileInputSchema>;

export const MiniAppDirectoryPathInputSchema = z.object({ path: MiniAppVirtualPathSchema }).strict();
export type MiniAppDirectoryPathInput = z.infer<typeof MiniAppDirectoryPathInputSchema>;

export const MiniAppStatResultSchema = z
  .object({
    path: z.string().min(1).max(4096),
    type: z.enum(["file", "directory"]),
    sizeBytes: z.number().int().nonnegative(),
  })
  .strict();
export type MiniAppStatResult = z.infer<typeof MiniAppStatResultSchema>;

export const MiniAppDirectoryEntrySchema = z
  .object({
    name: z.string().min(1).max(255),
    type: z.enum(["file", "directory"]),
    sizeBytes: z.number().int().nonnegative(),
  })
  .strict();
export type MiniAppDirectoryEntry = z.infer<typeof MiniAppDirectoryEntrySchema>;

export const MiniAppMkdirInputSchema = z
  .object({
    path: MiniAppVirtualPathSchema,
    recursive: z.boolean().default(false),
  })
  .strict();
export type MiniAppMkdirInput = z.infer<typeof MiniAppMkdirInputSchema>;

export const MiniAppRenameInputSchema = z
  .object({
    from: MiniAppVirtualPathSchema,
    to: MiniAppVirtualPathSchema,
  })
  .strict();
export type MiniAppRenameInput = z.infer<typeof MiniAppRenameInputSchema>;

export const MiniAppStorageKeySchema = z.string().trim().min(1).max(240).regex(/^[A-Za-z0-9._:-]+$/);
export const MiniAppStorageGetInputSchema = z.object({ key: MiniAppStorageKeySchema }).strict();
export const MiniAppStorageSetInputSchema = z.object({ key: MiniAppStorageKeySchema, value: z.unknown() }).strict();
export const MiniAppStorageDeleteInputSchema = z.object({ key: MiniAppStorageKeySchema }).strict();
export const MiniAppStorageKeysInputSchema = z.object({}).strict();

export const MiniAppHttpFetchInputSchema = z
  .object({
    url: z.string().url().max(4096),
    method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]).default("GET"),
    headers: z.record(z.string().max(160), z.string().max(4096)).default({}),
    body: z.string().max(1024 * 1024).optional(),
    timeoutMs: z.number().int().positive().max(60_000).default(15_000),
  })
  .strict();
export type MiniAppHttpFetchInput = z.infer<typeof MiniAppHttpFetchInputSchema>;

export const MiniAppHttpFetchResultSchema = z
  .object({
    status: z.number().int().min(100).max(599),
    headers: z.record(z.string(), z.string()),
    body: z.string(),
    sizeBytes: z.number().int().nonnegative(),
  })
  .strict();
export type MiniAppHttpFetchResult = z.infer<typeof MiniAppHttpFetchResultSchema>;

export const MiniAppAiSessionListInputSchema = z
  .object({
    page: z.number().int().min(1).max(500).default(1),
    pageSize: z.number().int().min(1).max(100).default(20),
  })
  .strict();
export const MiniAppAiSessionReadInputSchema = z.object({ sessionId: z.string().trim().min(1).max(160) }).strict();
export const MiniAppAiSessionTurnReadInputSchema = z
  .object({
    sessionId: z.string().trim().min(1).max(160),
    turnId: z.string().trim().min(1).max(240),
    page: z.number().int().min(1).max(500).default(1),
    pageSize: z.number().int().min(1).max(100).default(50),
  })
  .strict();
export const MiniAppAiSessionCreateInputSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(160),
    message: z.string().trim().min(1).max(20_000),
  })
  .strict();

export const MiniAppHostCallInputSchemas = {
  "fs.readFile": MiniAppReadFileInputSchema,
  "fs.writeFile": MiniAppWriteFileInputSchema,
  "fs.readdir": MiniAppDirectoryPathInputSchema,
  "fs.stat": MiniAppDirectoryPathInputSchema,
  "fs.remove": MiniAppDirectoryPathInputSchema,
  "fs.mkdir": MiniAppMkdirInputSchema,
  "fs.rename": MiniAppRenameInputSchema,
  "storage.get": MiniAppStorageGetInputSchema,
  "storage.set": MiniAppStorageSetInputSchema,
  "storage.delete": MiniAppStorageDeleteInputSchema,
  "storage.keys": MiniAppStorageKeysInputSchema,
  "http.fetch": MiniAppHttpFetchInputSchema,
  "ai.sessions.list": MiniAppAiSessionListInputSchema,
  "ai.sessions.read": MiniAppAiSessionReadInputSchema,
  "ai.sessions.turns.read": MiniAppAiSessionTurnReadInputSchema,
  "ai.sessions.create": MiniAppAiSessionCreateInputSchema,
} as const satisfies Record<MiniAppHostCallOperation, z.ZodType>;

export function serializeMiniAppExecutorFrame(frame: MiniAppExecutorFrame): string {
  return `${JSON.stringify(MiniAppExecutorFrameSchema.parse(frame))}\n`;
}

export function parseMiniAppExecutorFrame(value: unknown): MiniAppExecutorFrame {
  if (typeof value === "string") {
    if (Buffer.byteLength(value, "utf8") > MINI_APP_EXECUTOR_MAX_FRAME_BYTES) {
      throw new Error("Executor frame exceeds the maximum size.");
    }
    return MiniAppExecutorFrameSchema.parse(JSON.parse(value));
  }
  return MiniAppExecutorFrameSchema.parse(value);
}

export const MINI_APP_APP_VIRTUAL_ROOT = "/app";
export const MINI_APP_WORKSPACE_VIRTUAL_ROOT = "/workspace";
export const MINI_APP_DATA_VIRTUAL_ROOT = "/data";
export const MINI_APP_BACKEND_ENTRY = "index.js" satisfies string;

export { MiniAppPackagePathSchema };

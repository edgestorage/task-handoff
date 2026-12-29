import { z } from "zod";

export const ThMiniAppErrorCodeSchema = z.enum([
  "method_not_found",
  "input_invalid",
  "output_invalid",
  "capability_unavailable",
  "capability_denied",
  "no_session_context",
  "provider_unavailable",
  "provider_failed",
  "backend_failed",
  "timeout",
  "cancelled",
  "limit_exceeded",
  "executor_crashed",
  "backend_invalid",
  "backend_missing_dependency",
  "engine_unavailable",
  "version_mismatch",
  "idempotency_conflict",
  "transport_unavailable",
  "feature_disabled",
  "bridge_request_failed",
]);
export type ThMiniAppErrorCode = z.infer<typeof ThMiniAppErrorCodeSchema>;

export const ThMiniAppErrorSchema = z
  .object({
    code: ThMiniAppErrorCodeSchema,
    message: z.string().trim().min(1).max(4000),
    /** Caller-visible package-relative or virtual path only. */
    path: z.string().max(1024).optional(),
    retryable: z.boolean().default(false),
  })
  .strict();
export type ThMiniAppError = z.infer<typeof ThMiniAppErrorSchema>;

export class ThMiniAppProtocolError extends Error {
  readonly code: ThMiniAppErrorCode;
  readonly path?: string;
  readonly retryable: boolean;

  constructor(code: ThMiniAppErrorCode, message: string, options: { path?: string; retryable?: boolean; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ThMiniAppProtocolError";
    this.code = code;
    this.retryable = options.retryable === true;
    if (options.path !== undefined) this.path = options.path;
  }
}

export function thMiniAppError(
  code: ThMiniAppErrorCode,
  message: string,
  options: { path?: string; retryable?: boolean } = {},
): ThMiniAppError {
  return ThMiniAppErrorSchema.parse({
    code,
    message,
    retryable: options.retryable === true,
    ...(options.path === undefined ? {} : { path: options.path }),
  });
}

export function toThMiniAppError(error: unknown, fallbackCode: ThMiniAppErrorCode = "provider_failed"): ThMiniAppError {
  if (error instanceof ThMiniAppProtocolError) {
    return thMiniAppError(error.code, error.message, {
      retryable: error.retryable,
      ...(error.path === undefined ? {} : { path: error.path }),
    });
  }
  if (error instanceof z.ZodError) {
    return thMiniAppError("input_invalid", "The request did not match the required schema.");
  }
  const record = error && typeof error === "object" ? error as { code?: unknown; message?: unknown; path?: unknown } : {};
  const parsedCode = ThMiniAppErrorCodeSchema.safeParse(record.code);
  const code = parsedCode.success ? parsedCode.data : fallbackCode;
  const message = typeof record.message === "string" && record.message.trim()
    ? record.message.trim().slice(0, 4000)
    : "The th-mini-app operation failed.";
  const path = typeof record.path === "string" ? record.path.slice(0, 1024) : undefined;
  return thMiniAppError(code, message, path === undefined ? {} : { path });
}

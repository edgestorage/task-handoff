import type { ThMiniAppError, ThMiniAppErrorCode } from "@task-handoff/th-mini-app-protocol";

export class ThMiniAppSdkError extends Error {
  readonly code: ThMiniAppErrorCode;
  readonly path?: string;
  readonly retryable: boolean;

  constructor(error: ThMiniAppError) {
    super(error.message);
    this.name = "ThMiniAppSdkError";
    this.code = error.code;
    this.retryable = error.retryable;
    if (error.path !== undefined) this.path = error.path;
  }
}

export function sdkError(code: ThMiniAppErrorCode, message: string, options: { path?: string; retryable?: boolean } = {}) {
  return new ThMiniAppSdkError({
    code,
    message,
    retryable: options.retryable === true,
    ...(options.path === undefined ? {} : { path: options.path }),
  });
}

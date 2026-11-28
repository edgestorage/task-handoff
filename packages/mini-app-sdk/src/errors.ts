import type { MiniAppError, MiniAppErrorCode } from "@task-handoff/mini-app-protocol";

export class MiniAppSdkError extends Error {
  readonly code: MiniAppErrorCode;
  readonly path?: string;
  readonly retryable: boolean;

  constructor(error: MiniAppError) {
    super(error.message);
    this.name = "MiniAppSdkError";
    this.code = error.code;
    this.retryable = error.retryable;
    if (error.path !== undefined) this.path = error.path;
  }
}

export function sdkError(code: MiniAppErrorCode, message: string, options: { path?: string; retryable?: boolean } = {}) {
  return new MiniAppSdkError({
    code,
    message,
    retryable: options.retryable === true,
    ...(options.path === undefined ? {} : { path: options.path }),
  });
}

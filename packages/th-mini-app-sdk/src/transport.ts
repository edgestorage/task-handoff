import {
  TH_MINI_APP_SDK_CHANNEL,
  TH_MINI_APP_SDK_CHANNEL_VERSION,
  ThMiniAppCancelInputSchema,
  ThMiniAppSdkResponseSchema,
  type ThMiniAppSdkRequest,
  type ThMiniAppSdkResponse,
} from "@task-handoff/th-mini-app-protocol";

export interface ThMiniAppSdkTransport {
  request(request: ThMiniAppSdkRequest, options?: { signal?: AbortSignal }): Promise<ThMiniAppSdkResponse>;
  cancel?(requestId: string): void;
  close?(): void;
}

export function createMessagePortThMiniAppTransport(port: MessagePort): ThMiniAppSdkTransport {
  const pending = new Map<string, { resolve(value: ThMiniAppSdkResponse): void; reject(error: Error): void }>();
  let sequence = 0;
  let closed = false;
  const requestId = () => {
    sequence += 1;
    return globalThis.crypto && typeof globalThis.crypto.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `sdk-${Date.now().toString(36)}-${sequence.toString(36)}`;
  };
  port.onmessage = (event) => {
    const parsed = ThMiniAppSdkResponseSchema.safeParse(event.data);
    if (!parsed.success) return;
    const entry = pending.get(parsed.data.requestId);
    if (!entry) return;
    pending.delete(parsed.data.requestId);
    entry.resolve(parsed.data);
  };
  const post = (message: ThMiniAppSdkRequest) => {
    if (closed) throw new Error("The th-mini-app transport is closed.");
    port.postMessage(message);
  };
  return {
    request(message, options = {}) {
      if (closed) return Promise.reject(new Error("The th-mini-app transport is closed."));
      return new Promise<ThMiniAppSdkResponse>((resolve, reject) => {
        if (options.signal?.aborted) {
          reject(options.signal.reason);
          return;
        }
        pending.set(message.requestId, { resolve, reject });
        const abort = () => {
          pending.delete(message.requestId);
          reject(options.signal?.reason || new DOMException("The th-mini-app call was cancelled.", "AbortError"));
        };
        options.signal?.addEventListener("abort", abort, { once: true });
        try {
          post(message);
        } catch (error) {
          pending.delete(message.requestId);
          options.signal?.removeEventListener("abort", abort);
          reject(error);
        }
      }).finally(() => {
        pending.delete(message.requestId);
      });
    },
    cancel(targetRequestId) {
      if (closed) return;
      ThMiniAppCancelInputSchema.parse({ requestId: targetRequestId });
      post({
        channel: TH_MINI_APP_SDK_CHANNEL,
        version: TH_MINI_APP_SDK_CHANNEL_VERSION,
        type: "request",
        requestId: requestId(),
        operation: "backend.cancel",
        payload: { requestId: targetRequestId },
      });
    },
    close() {
      closed = true;
      for (const entry of pending.values()) entry.reject(new Error("The th-mini-app transport was closed."));
      pending.clear();
    },
  };
}

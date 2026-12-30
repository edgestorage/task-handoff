import {
  TH_MINI_APP_SDK_CHANNEL,
  TH_MINI_APP_SDK_CHANNEL_VERSION,
  ThMiniAppBackendStatusSchema,
  ThMiniAppClientInvokeInputSchema,
  ThMiniAppMethodIdSchema,
  ThMiniAppSdkRequestSchema,
  ThMiniAppSdkResponseSchema,
  compileThMiniAppJsonSchema,
  thMiniAppJsonByteLength,
  type ThMiniAppBackendStatus,
  type ThMiniAppCapability,
  type ThMiniAppCapabilityStatus,
  type ThMiniAppInvokeOptions,
  type ThMiniAppMethodDescriptor,
  type ThMiniAppAgentHostInvokedMessage,
  type ThMiniAppIdentity,
  type ThMiniAppSessionMessage,
  type ThMiniAppSessionInputOptions,
  type ThMiniAppSessionResult,
  type ThMiniAppSessionState,
} from "@task-handoff/th-mini-app-protocol";
import { z } from "zod";
import { ThMiniAppSdkError, sdkError } from "./errors.ts";
import type { ThMiniAppSdkTransport } from "./transport.ts";

export type ThMiniAppSdkMethodDescriptor = Omit<ThMiniAppMethodDescriptor, "capabilities"> & {
  readonly capabilities: readonly ThMiniAppCapability[];
};

export type ThMiniAppSdkInvokeOptions = ThMiniAppInvokeOptions & { signal?: AbortSignal };

const SdkInvokeOptionsSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(160).optional(),
    timeoutMs: z.number().int().positive().max(5 * 60_000).optional(),
    signal: z.custom<AbortSignal>((value) => value === undefined || (typeof AbortSignal !== "undefined" && value instanceof AbortSignal)).optional(),
  })
  .strict();

export type ThMiniAppSdk = {
  readonly available: boolean;
  readonly methods: readonly ThMiniAppSdkMethodDescriptor[];
  readonly capabilities: readonly ThMiniAppCapabilityStatus[];
  backend: {
    readonly available: boolean;
    readonly methods: readonly ThMiniAppSdkMethodDescriptor[];
    readonly capabilities: readonly ThMiniAppCapabilityStatus[];
    invoke<T = unknown>(method: string, input: unknown, options?: ThMiniAppSdkInvokeOptions): Promise<T>;
    cancel(requestId: string): void;
    hasMethod(method: string): boolean;
    catalog(): ThMiniAppBackendStatus;
  };
  dispose(): void;
};

export type ThMiniAppBrowserSdk = ThMiniAppSdk & {
  readonly app: ThMiniAppIdentity;
  readonly tools: {
    readonly names: readonly string[];
    register(name: string, handler: (args: Record<string, unknown>, context: { signal: AbortSignal }) => unknown): () => void;
    onInvoked(listener: (event: Omit<ThMiniAppAgentHostInvokedMessage, "channel" | "version" | "type">) => void): () => void;
  };
  readonly session: {
    getState(): Promise<Readonly<ThMiniAppSessionState>>;
    setInput(input: ThMiniAppSessionInputOptions): Promise<void>;
    onStateChange(listener: (state: Readonly<ThMiniAppSessionState>) => void): () => void;
    sendMessage(input: { text: string; mode?: ThMiniAppSessionMessage["mode"] }): Promise<ThMiniAppSessionResult>;
  };
};

export type CreateThMiniAppSdkOptions = {
  transport?: ThMiniAppSdkTransport;
  catalog?: ThMiniAppBackendStatus | null;
  requestIdFactory?: () => string;
};

let fallbackSequence = 0;

function defaultRequestId() {
  fallbackSequence += 1;
  return globalThis.crypto && typeof globalThis.crypto.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `th-mini-app-${Date.now().toString(36)}-${fallbackSequence.toString(36)}`;
}

function emptyCatalog(): ThMiniAppBackendStatus {
  return {
    available: false,
    methods: [],
    capabilities: [],
  };
}

export function createThMiniAppSdk(options: CreateThMiniAppSdkOptions = {}): ThMiniAppSdk {
  const transport = options.transport;
  const catalog = options.catalog ? ThMiniAppBackendStatusSchema.parse(options.catalog) : emptyCatalog();
  const requestIdFactory = options.requestIdFactory || defaultRequestId;
  const available = Boolean(transport && catalog.available);
  const methods: readonly ThMiniAppSdkMethodDescriptor[] = Object.freeze(catalog.methods.map((method) => Object.freeze({
    ...method,
    capabilities: Object.freeze([...method.capabilities]),
  })));
  const capabilities = Object.freeze((available ? catalog.capabilities : []).map((capability) => Object.freeze({ ...capability })));
  const methodMap = new Map(methods.map((method) => [method.id, method]));
  const invoke = async <T = unknown>(methodInput: string, input: unknown, invokeOptions: ThMiniAppSdkInvokeOptions = {}): Promise<T> => {
    if (!ThMiniAppMethodIdSchema.safeParse(methodInput).success) {
      throw sdkError("method_not_found", "The requested th-mini-app method is not declared.");
    }
    const method = methodMap.get(methodInput);
    if (!method) throw sdkError("method_not_found", `TH App method ${methodInput} is not declared.`, { path: methodInput });
    let parsedOptions: ThMiniAppSdkInvokeOptions;
    try {
      parsedOptions = SdkInvokeOptionsSchema.parse(invokeOptions);
    } catch {
      throw sdkError("input_invalid", "The invoke options do not match the public th-mini-app contract.");
    }
    const wireOptions = {
      ...(parsedOptions.clientRequestId === undefined ? {} : { clientRequestId: parsedOptions.clientRequestId }),
      ...(parsedOptions.timeoutMs === undefined ? {} : { timeoutMs: parsedOptions.timeoutMs }),
    };
    let parsedInvoke;
    try {
      parsedInvoke = ThMiniAppClientInvokeInputSchema.parse({ method: methodInput, input, options: wireOptions });
    } catch {
      throw sdkError("input_invalid", "The invoke options do not match the public th-mini-app contract.");
    }
    if (thMiniAppJsonByteLength(parsedInvoke.input) > 1024 * 1024) {
      throw sdkError("limit_exceeded", "The method input exceeds the size limit.");
    }
    if (!compileThMiniAppJsonSchema(method.inputSchema).safeParse(parsedInvoke.input).success) {
      throw sdkError("input_invalid", "The method input does not match its schema.");
    }
    if (!transport || !catalog.available) {
      throw sdkError("transport_unavailable", "This th-mini-app is running without a backend host.", { retryable: false });
    }
    if (parsedOptions.clientRequestId && !method.idempotent) {
      // The request is still allowed, but callers receive the descriptor's
      // idempotent=false signal instead of the SDK retrying it automatically.
    }
    if (parsedOptions.timeoutMs && parsedOptions.timeoutMs > method.timeoutMs) {
      throw sdkError("limit_exceeded", "The requested timeout exceeds the method contract.");
    }
    const requestId = requestIdFactory();
    const request = ThMiniAppSdkRequestSchema.parse({
      channel: TH_MINI_APP_SDK_CHANNEL,
      version: TH_MINI_APP_SDK_CHANNEL_VERSION,
      type: "request",
      requestId,
      operation: "backend.invoke",
      payload: parsedInvoke,
    });
    const abort = () => transport.cancel?.(requestId);
    if (parsedOptions.signal?.aborted) abort();
    else parsedOptions.signal?.addEventListener("abort", abort, { once: true });
    try {
      const response = await transport.request(request, parsedOptions.signal ? { signal: parsedOptions.signal } : {});
      const parsedResponse = ThMiniAppSdkResponseSchema.parse(response);
      if (parsedResponse.requestId !== requestId) {
        throw sdkError("bridge_request_failed", "The host returned a response for another request.");
      }
      if ("error" in parsedResponse) throw new ThMiniAppSdkError(parsedResponse.error);
      if (!compileThMiniAppJsonSchema(method.outputSchema).safeParse(parsedResponse.result).success) {
        throw sdkError("output_invalid", "The host returned a result outside the method schema.");
      }
      return parsedResponse.result as T;
    } catch (error) {
      if (error instanceof ThMiniAppSdkError) throw error;
      if (parsedOptions.signal?.aborted) {
        throw sdkError("cancelled", "The th-mini-app call was cancelled.");
      }
      if (error instanceof DOMException && error.name === "AbortError") throw sdkError("cancelled", "The th-mini-app call was cancelled.");
      throw sdkError("transport_unavailable", error instanceof Error ? error.message : "The th-mini-app transport failed.");
    } finally {
      parsedOptions.signal?.removeEventListener("abort", abort);
    }
  };

  const backend = Object.freeze({
    available,
    methods,
    capabilities,
    invoke,
    cancel(requestId: string) {
      if (!transport?.cancel) return;
      transport.cancel(requestId);
    },
    hasMethod(method: string) {
      return methodMap.has(method);
    },
    catalog() {
      return ThMiniAppBackendStatusSchema.parse({
        available,
        methods: methods.map((method) => ({ ...method, capabilities: [...method.capabilities] })),
        capabilities,
      });
    },
  });

  return Object.freeze({
    available,
    methods,
    capabilities,
    backend,
    dispose() {
      transport?.close?.();
    },
  });
}

export function installThMiniAppSdk(target: Record<string, unknown>, sdk: ThMiniAppSdk) {
  Object.defineProperty(target, "thapp", {
    value: sdk,
    configurable: false,
    enumerable: true,
    writable: false,
  });
  return sdk;
}

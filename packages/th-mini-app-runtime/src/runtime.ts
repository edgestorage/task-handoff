import crypto from "node:crypto";
import { z } from "zod";
import {
  ThMiniAppBackendStatusSchema,
  ThMiniAppCapabilityStatusSchema,
  ThMiniAppErrorSchema,
  ThMiniAppExecutionBindingSchema,
  ThMiniAppInvokeOutcomeSchema,
  ThMiniAppMethodDescriptorSchema,
  ThMiniAppRequestIdSchema,
  ThMiniAppProtocolError,
  compileThMiniAppJsonSchema,
  thMiniAppJsonByteLength,
  TH_MINI_APP_CAPABILITIES,
  type ThMiniAppBackendStatus,
  type ThMiniAppCapability,
  type ThMiniAppCapabilityStatus,
  type ThMiniAppExecutionBinding,
  type ThMiniAppHostCallFrame,
  type ThMiniAppInvokeOutcome,
  type ThMiniAppMethodDescriptor,
} from "@task-handoff/th-mini-app-protocol";
import { ThMiniAppCapabilityBroker, type ThMiniAppCapabilityEnvironment } from "./capabilities.ts";
import type { ThMiniAppLoadedBackendPackage } from "./package.ts";
import type { ThMiniAppProviderProbe } from "@task-handoff/th-mini-app-protocol";
import type { ThMiniAppProviderRegistry } from "./provider.ts";
import type { ThMiniAppInvocationDiagnostics } from "./debug-trace.ts";

export type ThMiniAppRuntimeCapabilityOptions = Omit<
  ThMiniAppCapabilityEnvironment,
  "appId" | "revision" | "requestId" | "method" | "appRoot" | "signal"
>;

export type ThMiniAppRuntimeInvokeInput = {
  appId: string;
  revision: number;
  binding: ThMiniAppExecutionBinding;
  backend: ThMiniAppLoadedBackendPackage;
  contextId: string;
  method: string;
  input: unknown;
  /** Host-correlated request ID, shared with the invoking transport. */
  requestId?: string;
  clientRequestId?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  capabilities: ThMiniAppRuntimeCapabilityOptions;
  diagnostics?: ThMiniAppInvocationDiagnostics;
};

export type ThMiniAppRuntimeOptions = {
  providers: ThMiniAppProviderRegistry;
  maxConcurrentInvocations?: number;
  maxConcurrentPerApp?: number;
  maxTimeoutMs?: number;
  idempotencyTtlMs?: number;
  now?: () => number;
  requestIdFactory?: () => string;
};

type IdempotencyEntry = {
  fingerprint: string;
  expiresAt: number;
  promise: Promise<ThMiniAppInvokeOutcome>;
};

function methodDescriptor(value: ThMiniAppMethodDescriptor): ThMiniAppMethodDescriptor {
  return ThMiniAppMethodDescriptorSchema.parse(value);
}

function normalizeProviderError(error: unknown, fallback: "provider_failed" | "executor_crashed" = "provider_failed") {
  if (error instanceof ThMiniAppProtocolError) {
    return ThMiniAppErrorSchema.parse({
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      ...(error.path === undefined ? {} : { path: error.path }),
    });
  }
  const parsed = ThMiniAppErrorSchema.safeParse(error);
  if (parsed.success) return parsed.data;
  return ThMiniAppErrorSchema.parse({
    code: fallback,
    message: error instanceof Error ? error.message.slice(0, 4000) : "The th-mini-app execution Provider failed.",
    retryable: false,
  });
}

function failure(requestId: string, method: string | undefined, error: ThMiniAppErrorSchemaType): ThMiniAppInvokeOutcome {
  const parsedMethod = method === undefined ? undefined : ThMiniAppMethodDescriptorSchema.shape.id.safeParse(method);
  return ThMiniAppInvokeOutcomeSchema.parse({
    ok: false,
    requestId,
    ...(parsedMethod?.success ? { method: parsedMethod.data } : {}),
    error,
  });
}

type ThMiniAppErrorSchemaType = z.infer<typeof ThMiniAppErrorSchema>;

export class ThMiniAppRuntime {
  private readonly providers: ThMiniAppProviderRegistry;
  private readonly maxConcurrentInvocations: number;
  private readonly maxConcurrentPerApp: number;
  private readonly maxTimeoutMs: number;
  private readonly idempotencyTtlMs: number;
  private readonly now: () => number;
  private readonly requestIdFactory: () => string;
  private activeInvocations = 0;
  private readonly activeByApp = new Map<string, number>();
  private readonly activeRequests = new Map<string, { appId: string; controller: AbortController }>();
  private readonly idempotency = new Map<string, IdempotencyEntry>();

  constructor(options: ThMiniAppRuntimeOptions) {
    this.providers = options.providers;
    this.maxConcurrentInvocations = options.maxConcurrentInvocations ?? 16;
    this.maxConcurrentPerApp = options.maxConcurrentPerApp ?? 4;
    this.maxTimeoutMs = options.maxTimeoutMs ?? 5 * 60_000;
    this.idempotencyTtlMs = options.idempotencyTtlMs ?? 5 * 60_000;
    this.now = options.now || Date.now;
    this.requestIdFactory = options.requestIdFactory || (() => crypto.randomUUID());
  }

  methodCatalog(input: {
    appId: string;
    revision: number;
    backend: ThMiniAppLoadedBackendPackage;
    capabilities: ThMiniAppRuntimeCapabilityOptions;
    providerAvailable?: boolean;
  }): ThMiniAppBackendStatus {
    const broker = this.brokerFor(input.appId, input.revision, "catalog", "backend.catalog", input.backend, input.capabilities);
    const availability = new Map<ThMiniAppCapability, boolean>(
      broker.capabilities.map((capability) => [capability, true]),
    );
    for (const capability of TH_MINI_APP_CAPABILITIES) {
      if (!availability.has(capability)) availability.set(capability, false);
    }
    const capabilities: ThMiniAppCapabilityStatus[] = [...availability.entries()].map(([capability, available]) => ({ capability, available }));
    const providerAvailable = input.providerAvailable !== false;
    const methods = providerAvailable
      ? input.backend.manifest.methods
        .filter((method) => method.capabilities.every((capability) => broker.has(capability)))
        .map(methodDescriptor)
      : [];
    return ThMiniAppBackendStatusSchema.parse({
      available: providerAvailable,
      methods,
      capabilities,
    });
  }

  probeProvider(providerId: string): Promise<ThMiniAppProviderProbe> {
    return this.providers.probe(providerId);
  }

  async invoke(input: ThMiniAppRuntimeInvokeInput): Promise<ThMiniAppInvokeOutcome> {
    const suppliedRequestId = input.requestId === undefined
      ? undefined
      : ThMiniAppRequestIdSchema.safeParse(input.requestId);
    const requestId = suppliedRequestId?.success ? suppliedRequestId.data : this.requestIdFactory();
    let method: string | undefined = input.method;
    try {
      if (!ThMiniAppMethodDescriptorSchema.shape.id.safeParse(input.method).success) {
        throw new ThMiniAppProtocolError("method_not_found", `TH Mini App method ${input.method} is not declared.`);
      }
      const binding = ThMiniAppExecutionBindingSchema.parse(input.binding);
      if (binding.appId !== input.appId || binding.revision !== input.revision || binding.backendDigest !== input.backend.digest) {
        throw new ThMiniAppProtocolError("version_mismatch", "The execution binding does not match the selected App revision.");
      }
      const descriptor = input.backend.manifest.methods.find((candidate) => candidate.id === input.method);
      if (!descriptor) throw new ThMiniAppProtocolError("method_not_found", `TH Mini App method ${input.method} is not declared.`);
      const broker = this.brokerFor(
        input.appId,
        input.revision,
        requestId,
        input.method,
        input.backend,
        input.capabilities,
        { allowedCapabilities: descriptor.capabilities, signal: input.signal },
      );
      for (const capability of descriptor.capabilities) {
        if (!broker.has(capability)) {
          throw new ThMiniAppProtocolError("capability_unavailable", `Capability ${capability} is not available for this App.`);
        }
      }
      const inputBytes = thMiniAppJsonByteLength(input.input);
      if (inputBytes > 1024 * 1024) throw new ThMiniAppProtocolError("limit_exceeded", "The method input exceeds the size limit.");
      const inputSchema = compileThMiniAppJsonSchema(descriptor.inputSchema);
      const parsedInput = inputSchema.safeParse(input.input);
      if (!parsedInput.success) throw new ThMiniAppProtocolError("input_invalid", "The method input does not match its schema.");

      const timeoutMs = Math.min(descriptor.timeoutMs, input.timeoutMs ?? descriptor.timeoutMs, this.maxTimeoutMs);
      if (timeoutMs <= 0) throw new ThMiniAppProtocolError("limit_exceeded", "The method deadline is outside the supported range.");
      const idempotencyKey = descriptor.idempotent && input.clientRequestId
        ? `${input.appId}\0${input.revision}\0${descriptor.id}\0${input.clientRequestId}`
        : undefined;
      const fingerprint = JSON.stringify({
        input: parsedInput.data,
        providerId: binding.providerId,
        backendDigest: binding.backendDigest,
      });
      if (idempotencyKey) {
        const existing = this.idempotency.get(idempotencyKey);
        if (existing && existing.expiresAt > this.now()) {
          if (existing.fingerprint !== fingerprint) {
            throw new ThMiniAppProtocolError("idempotency_conflict", "The client request ID was already used for a different invocation.");
          }
          return await existing.promise;
        }
        if (existing) this.idempotency.delete(idempotencyKey);
      }

      this.assertCapacity(input.appId);
      const controller = new AbortController();
      const abort = () => controller.abort(input.signal?.reason);
      if (input.signal?.aborted) abort();
      else input.signal?.addEventListener("abort", abort, { once: true });
      this.activeInvocations += 1;
      this.activeByApp.set(input.appId, (this.activeByApp.get(input.appId) || 0) + 1);
      this.activeRequests.set(requestId, { appId: input.appId, controller });
      const promise = this.execute({
        requestId,
        appId: input.appId,
        revision: input.revision,
        binding,
        backend: input.backend,
        contextId: input.contextId,
        method: descriptor,
        input: parsedInput.data,
        timeoutMs,
        signal: controller.signal,
        broker,
        ...(input.diagnostics ? { diagnostics: input.diagnostics } : {}),
      }).finally(() => {
        input.signal?.removeEventListener("abort", abort);
        this.activeInvocations = Math.max(0, this.activeInvocations - 1);
        const count = (this.activeByApp.get(input.appId) || 1) - 1;
        if (count > 0) this.activeByApp.set(input.appId, count);
        else this.activeByApp.delete(input.appId);
        this.activeRequests.delete(requestId);
      });
      if (idempotencyKey) {
        this.idempotency.set(idempotencyKey, {
          fingerprint,
          expiresAt: this.now() + this.idempotencyTtlMs,
          promise,
        });
      }
      return await promise;
    } catch (error) {
      return failure(requestId, method, normalizeProviderError(error));
    }
  }

  cancel(requestId: string) {
    const active = this.activeRequests.get(requestId);
    if (!active) return false;
    active.controller.abort(new DOMException("The th-mini-app invocation was cancelled.", "AbortError"));
    return true;
  }

  async dispose() {
    for (const active of this.activeRequests.values()) active.controller.abort();
    this.idempotency.clear();
    await this.providers.dispose();
  }

  private assertCapacity(appId: string) {
    if (this.activeInvocations >= this.maxConcurrentInvocations) {
      throw new ThMiniAppProtocolError("limit_exceeded", "The host reached its concurrent invocation limit.");
    }
    if ((this.activeByApp.get(appId) || 0) >= this.maxConcurrentPerApp) {
      throw new ThMiniAppProtocolError("limit_exceeded", "This App reached its concurrent invocation limit.");
    }
  }

  private brokerFor(
    appId: string,
    revision: number,
    requestId: string,
    method: string,
    backend: ThMiniAppLoadedBackendPackage,
    capabilities: ThMiniAppRuntimeCapabilityOptions,
    invocation: { allowedCapabilities?: readonly ThMiniAppCapability[]; signal?: AbortSignal } = {},
  ) {
    return new ThMiniAppCapabilityBroker({
      ...capabilities,
      appId,
      revision,
      requestId,
      method,
      appRoot: backend.root,
      ...(invocation.allowedCapabilities ? { allowedCapabilities: invocation.allowedCapabilities } : {}),
      ...(invocation.signal ? { signal: invocation.signal } : {}),
    });
  }

  private async execute(input: {
    requestId: string;
    appId: string;
    revision: number;
    binding: ThMiniAppExecutionBinding;
    backend: ThMiniAppLoadedBackendPackage;
    contextId: string;
    method: ThMiniAppMethodDescriptor;
    input: unknown;
    timeoutMs: number;
    signal: AbortSignal;
    broker: ThMiniAppCapabilityBroker;
    diagnostics?: ThMiniAppInvocationDiagnostics;
  }): Promise<ThMiniAppInvokeOutcome> {
    let provider: ReturnType<ThMiniAppProviderRegistry["get"]>;
    try {
      const probe = await this.providers.probe(input.binding.providerId);
      if (!probe.available) {
        return failure(input.requestId, input.method.id, ThMiniAppErrorSchema.parse({
          code: "provider_unavailable",
          message: probe.reason || "The App execution Provider is unavailable.",
          retryable: false,
        }));
      }
      const engine = probe.engines.find((candidate) => candidate.engine === input.backend.manifest.runtime.engine);
      if (!engine?.available || !engine.abiVersions.includes(input.backend.manifest.runtime.abiVersion)) {
        return failure(input.requestId, input.method.id, ThMiniAppErrorSchema.parse({
          code: "engine_unavailable",
          message: `The ${input.backend.manifest.runtime.engine} execution engine is unavailable.`,
          retryable: false,
        }));
      }
      provider = this.providers.get(input.binding.providerId);
      if (!provider) throw new ThMiniAppProtocolError("provider_unavailable", "The App execution Provider is not registered.");
      const result = await this.invokeProvider(provider, input);
      if ("error" in result) return failure(input.requestId, input.method.id, normalizeProviderError(result.error));
      return this.validateAndReturn(input.requestId, input.method, result.result);
    } catch (error) {
      if (input.signal.aborted) {
        return failure(input.requestId, input.method.id, ThMiniAppErrorSchema.parse({
          code: "cancelled",
          message: "The th-mini-app invocation was cancelled.",
          retryable: false,
        }));
      }
      return failure(input.requestId, input.method.id, normalizeProviderError(error));
    }
  }

  private async invokeProvider(
    provider: NonNullable<ReturnType<ThMiniAppProviderRegistry["get"]>>,
    input: {
      requestId: string;
      appId: string;
      revision: number;
      binding: ThMiniAppExecutionBinding;
      backend: ThMiniAppLoadedBackendPackage;
      contextId: string;
      method: ThMiniAppMethodDescriptor;
      input: unknown;
      timeoutMs: number;
      signal: AbortSignal;
      broker: ThMiniAppCapabilityBroker;
      diagnostics?: ThMiniAppInvocationDiagnostics;
    },
  ) {
    let timedOut = false;
    const controller = new AbortController();
    const abort = () => controller.abort(input.signal.reason);
    if (input.signal.aborted) abort();
    else input.signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new DOMException("The th-mini-app invocation timed out.", "TimeoutError"));
    }, input.timeoutMs);
    const invocation = provider.invoke({
      requestId: input.requestId,
      contextId: input.contextId,
      binding: input.binding,
      backend: input.backend,
      method: input.method,
      input: input.input,
      capabilities: input.broker.capabilities,
      timeoutMs: input.timeoutMs,
      maxOutputBytes: input.method.maxOutputBytes,
      signal: controller.signal,
      ...(input.diagnostics?.stderr ? { stderr: input.diagnostics.stderr } : {}),
      hostCall: async (call: ThMiniAppHostCallFrame) => input.broker.call(call),
    });
    const deadline = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
    });
    try {
      const result = await Promise.race([invocation, deadline]);
      return result;
    } catch (error) {
      if (timedOut) {
        void provider.cancel(input.requestId, input.binding).catch(() => undefined);
        return { ok: false as const, error: { code: "timeout", message: `The th-mini-app method exceeded ${input.timeoutMs} ms.`, retryable: false } };
      }
      if (input.signal.aborted) void provider.cancel(input.requestId, input.binding).catch(() => undefined);
      throw error;
    } finally {
      clearTimeout(timer);
      input.signal.removeEventListener("abort", abort);
    }
  }

  private validateAndReturn(requestId: string, method: ThMiniAppMethodDescriptor, value: unknown): ThMiniAppInvokeOutcome {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
      return failure(requestId, method.id, ThMiniAppErrorSchema.parse({ code: "output_invalid", message: "The method returned a non-JSON result.", retryable: false }));
    }
    if (Buffer.byteLength(serialized, "utf8") > method.maxOutputBytes) {
      return failure(requestId, method.id, ThMiniAppErrorSchema.parse({ code: "limit_exceeded", message: "The method result exceeds the output limit.", retryable: false }));
    }
    const schema = compileThMiniAppJsonSchema(method.outputSchema);
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      return failure(requestId, method.id, ThMiniAppErrorSchema.parse({ code: "output_invalid", message: "The method result does not match its schema.", retryable: false }));
    }
    return ThMiniAppInvokeOutcomeSchema.parse({ ok: true, requestId, method: method.id, result: parsed.data, replayed: false });
  }
}

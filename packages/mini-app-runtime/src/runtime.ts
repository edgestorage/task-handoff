import crypto from "node:crypto";
import { z } from "zod";
import {
  MiniAppBackendStatusSchema,
  MiniAppCapabilityStatusSchema,
  MiniAppErrorSchema,
  MiniAppExecutionBindingSchema,
  MiniAppInvokeOutcomeSchema,
  MiniAppMethodDescriptorSchema,
  MiniAppRequestIdSchema,
  MiniAppProtocolError,
  compileMiniAppJsonSchema,
  miniAppJsonByteLength,
  MINI_APP_CAPABILITIES,
  type MiniAppBackendStatus,
  type MiniAppCapability,
  type MiniAppCapabilityStatus,
  type MiniAppExecutionBinding,
  type MiniAppHostCallFrame,
  type MiniAppInvokeOutcome,
  type MiniAppMethodDescriptor,
} from "@task-handoff/mini-app-protocol";
import { MiniAppCapabilityBroker, type MiniAppCapabilityEnvironment } from "./capabilities.ts";
import type { MiniAppLoadedBackendPackage } from "./package.ts";
import type { MiniAppProviderProbe } from "@task-handoff/mini-app-protocol";
import type { MiniAppProviderRegistry } from "./provider.ts";
import type { MiniAppInvocationDiagnostics } from "./debug-trace.ts";

export type MiniAppRuntimeCapabilityOptions = Omit<
  MiniAppCapabilityEnvironment,
  "appId" | "revision" | "requestId" | "method" | "appRoot" | "signal"
>;

export type MiniAppRuntimeInvokeInput = {
  appId: string;
  revision: number;
  binding: MiniAppExecutionBinding;
  backend: MiniAppLoadedBackendPackage;
  contextId: string;
  method: string;
  input: unknown;
  /** Host-correlated request ID, shared with the invoking transport. */
  requestId?: string;
  clientRequestId?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  capabilities: MiniAppRuntimeCapabilityOptions;
  diagnostics?: MiniAppInvocationDiagnostics;
};

export type MiniAppRuntimeOptions = {
  providers: MiniAppProviderRegistry;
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
  promise: Promise<MiniAppInvokeOutcome>;
};

function methodDescriptor(value: MiniAppMethodDescriptor): MiniAppMethodDescriptor {
  return MiniAppMethodDescriptorSchema.parse(value);
}

function normalizeProviderError(error: unknown, fallback: "provider_failed" | "executor_crashed" = "provider_failed") {
  if (error instanceof MiniAppProtocolError) {
    return MiniAppErrorSchema.parse({
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      ...(error.path === undefined ? {} : { path: error.path }),
    });
  }
  const parsed = MiniAppErrorSchema.safeParse(error);
  if (parsed.success) return parsed.data;
  return MiniAppErrorSchema.parse({
    code: fallback,
    message: error instanceof Error ? error.message.slice(0, 4000) : "The mini-app execution Provider failed.",
    retryable: false,
  });
}

function failure(requestId: string, method: string | undefined, error: MiniAppErrorSchemaType): MiniAppInvokeOutcome {
  const parsedMethod = method === undefined ? undefined : MiniAppMethodDescriptorSchema.shape.id.safeParse(method);
  return MiniAppInvokeOutcomeSchema.parse({
    ok: false,
    requestId,
    ...(parsedMethod?.success ? { method: parsedMethod.data } : {}),
    error,
  });
}

type MiniAppErrorSchemaType = z.infer<typeof MiniAppErrorSchema>;

export class MiniAppRuntime {
  private readonly providers: MiniAppProviderRegistry;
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

  constructor(options: MiniAppRuntimeOptions) {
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
    backend: MiniAppLoadedBackendPackage;
    capabilities: MiniAppRuntimeCapabilityOptions;
    providerAvailable?: boolean;
  }): MiniAppBackendStatus {
    const broker = this.brokerFor(input.appId, input.revision, "catalog", "backend.catalog", input.backend, input.capabilities);
    const availability = new Map<MiniAppCapability, boolean>(
      broker.capabilities.map((capability) => [capability, true]),
    );
    for (const capability of MINI_APP_CAPABILITIES) {
      if (!availability.has(capability)) availability.set(capability, false);
    }
    const capabilities: MiniAppCapabilityStatus[] = [...availability.entries()].map(([capability, available]) => ({ capability, available }));
    const providerAvailable = input.providerAvailable !== false;
    const methods = providerAvailable
      ? input.backend.manifest.methods
        .filter((method) => method.capabilities.every((capability) => broker.has(capability)))
        .map(methodDescriptor)
      : [];
    return MiniAppBackendStatusSchema.parse({
      available: providerAvailable,
      methods,
      capabilities,
    });
  }

  probeProvider(providerId: string): Promise<MiniAppProviderProbe> {
    return this.providers.probe(providerId);
  }

  async invoke(input: MiniAppRuntimeInvokeInput): Promise<MiniAppInvokeOutcome> {
    const suppliedRequestId = input.requestId === undefined
      ? undefined
      : MiniAppRequestIdSchema.safeParse(input.requestId);
    const requestId = suppliedRequestId?.success ? suppliedRequestId.data : this.requestIdFactory();
    let method: string | undefined = input.method;
    try {
      if (!MiniAppMethodDescriptorSchema.shape.id.safeParse(input.method).success) {
        throw new MiniAppProtocolError("method_not_found", `Mini-app method ${input.method} is not declared.`);
      }
      const binding = MiniAppExecutionBindingSchema.parse(input.binding);
      if (binding.appId !== input.appId || binding.revision !== input.revision || binding.backendDigest !== input.backend.digest) {
        throw new MiniAppProtocolError("version_mismatch", "The execution binding does not match the selected App revision.");
      }
      const descriptor = input.backend.manifest.methods.find((candidate) => candidate.id === input.method);
      if (!descriptor) throw new MiniAppProtocolError("method_not_found", `Mini-app method ${input.method} is not declared.`);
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
          throw new MiniAppProtocolError("capability_unavailable", `Capability ${capability} is not available for this App.`);
        }
      }
      const inputBytes = miniAppJsonByteLength(input.input);
      if (inputBytes > 1024 * 1024) throw new MiniAppProtocolError("limit_exceeded", "The method input exceeds the size limit.");
      const inputSchema = compileMiniAppJsonSchema(descriptor.inputSchema);
      const parsedInput = inputSchema.safeParse(input.input);
      if (!parsedInput.success) throw new MiniAppProtocolError("input_invalid", "The method input does not match its schema.");

      const timeoutMs = Math.min(descriptor.timeoutMs, input.timeoutMs ?? descriptor.timeoutMs, this.maxTimeoutMs);
      if (timeoutMs <= 0) throw new MiniAppProtocolError("limit_exceeded", "The method deadline is outside the supported range.");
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
            throw new MiniAppProtocolError("idempotency_conflict", "The client request ID was already used for a different invocation.");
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
    active.controller.abort(new DOMException("The mini-app invocation was cancelled.", "AbortError"));
    return true;
  }

  async dispose() {
    for (const active of this.activeRequests.values()) active.controller.abort();
    this.idempotency.clear();
    await this.providers.dispose();
  }

  private assertCapacity(appId: string) {
    if (this.activeInvocations >= this.maxConcurrentInvocations) {
      throw new MiniAppProtocolError("limit_exceeded", "The host reached its concurrent invocation limit.");
    }
    if ((this.activeByApp.get(appId) || 0) >= this.maxConcurrentPerApp) {
      throw new MiniAppProtocolError("limit_exceeded", "This App reached its concurrent invocation limit.");
    }
  }

  private brokerFor(
    appId: string,
    revision: number,
    requestId: string,
    method: string,
    backend: MiniAppLoadedBackendPackage,
    capabilities: MiniAppRuntimeCapabilityOptions,
    invocation: { allowedCapabilities?: readonly MiniAppCapability[]; signal?: AbortSignal } = {},
  ) {
    return new MiniAppCapabilityBroker({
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
    binding: MiniAppExecutionBinding;
    backend: MiniAppLoadedBackendPackage;
    contextId: string;
    method: MiniAppMethodDescriptor;
    input: unknown;
    timeoutMs: number;
    signal: AbortSignal;
    broker: MiniAppCapabilityBroker;
    diagnostics?: MiniAppInvocationDiagnostics;
  }): Promise<MiniAppInvokeOutcome> {
    let provider: ReturnType<MiniAppProviderRegistry["get"]>;
    try {
      const probe = await this.providers.probe(input.binding.providerId);
      if (!probe.available) {
        return failure(input.requestId, input.method.id, MiniAppErrorSchema.parse({
          code: "provider_unavailable",
          message: probe.reason || "The App execution Provider is unavailable.",
          retryable: false,
        }));
      }
      const engine = probe.engines.find((candidate) => candidate.engine === input.backend.manifest.runtime.engine);
      if (!engine?.available || !engine.abiVersions.includes(input.backend.manifest.runtime.abiVersion)) {
        return failure(input.requestId, input.method.id, MiniAppErrorSchema.parse({
          code: "engine_unavailable",
          message: `The ${input.backend.manifest.runtime.engine} execution engine is unavailable.`,
          retryable: false,
        }));
      }
      provider = this.providers.get(input.binding.providerId);
      if (!provider) throw new MiniAppProtocolError("provider_unavailable", "The App execution Provider is not registered.");
      const result = await this.invokeProvider(provider, input);
      if ("error" in result) return failure(input.requestId, input.method.id, normalizeProviderError(result.error));
      return this.validateAndReturn(input.requestId, input.method, result.result);
    } catch (error) {
      if (input.signal.aborted) {
        return failure(input.requestId, input.method.id, MiniAppErrorSchema.parse({
          code: "cancelled",
          message: "The mini-app invocation was cancelled.",
          retryable: false,
        }));
      }
      return failure(input.requestId, input.method.id, normalizeProviderError(error));
    }
  }

  private async invokeProvider(
    provider: NonNullable<ReturnType<MiniAppProviderRegistry["get"]>>,
    input: {
      requestId: string;
      appId: string;
      revision: number;
      binding: MiniAppExecutionBinding;
      backend: MiniAppLoadedBackendPackage;
      contextId: string;
      method: MiniAppMethodDescriptor;
      input: unknown;
      timeoutMs: number;
      signal: AbortSignal;
      broker: MiniAppCapabilityBroker;
      diagnostics?: MiniAppInvocationDiagnostics;
    },
  ) {
    let timedOut = false;
    const controller = new AbortController();
    const abort = () => controller.abort(input.signal.reason);
    if (input.signal.aborted) abort();
    else input.signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new DOMException("The mini-app invocation timed out.", "TimeoutError"));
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
      hostCall: async (call: MiniAppHostCallFrame) => input.broker.call(call),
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
        return { ok: false as const, error: { code: "timeout", message: `The mini-app method exceeded ${input.timeoutMs} ms.`, retryable: false } };
      }
      if (input.signal.aborted) void provider.cancel(input.requestId, input.binding).catch(() => undefined);
      throw error;
    } finally {
      clearTimeout(timer);
      input.signal.removeEventListener("abort", abort);
    }
  }

  private validateAndReturn(requestId: string, method: MiniAppMethodDescriptor, value: unknown): MiniAppInvokeOutcome {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
      return failure(requestId, method.id, MiniAppErrorSchema.parse({ code: "output_invalid", message: "The method returned a non-JSON result.", retryable: false }));
    }
    if (Buffer.byteLength(serialized, "utf8") > method.maxOutputBytes) {
      return failure(requestId, method.id, MiniAppErrorSchema.parse({ code: "limit_exceeded", message: "The method result exceeds the output limit.", retryable: false }));
    }
    const schema = compileMiniAppJsonSchema(method.outputSchema);
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      return failure(requestId, method.id, MiniAppErrorSchema.parse({ code: "output_invalid", message: "The method result does not match its schema.", retryable: false }));
    }
    return MiniAppInvokeOutcomeSchema.parse({ ok: true, requestId, method: method.id, result: parsed.data, replayed: false });
  }
}

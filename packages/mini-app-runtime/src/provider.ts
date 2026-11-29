import {
  MiniAppExecutionBindingSchema,
  MiniAppProviderIdSchema,
  MiniAppProviderProbeSchema,
  MiniAppProtocolError,
  type MiniAppCapability,
  type MiniAppHostCallFrame,
  type MiniAppMethodDescriptor,
  type MiniAppProviderProbe,
} from "@task-handoff/mini-app-protocol";
import type { MiniAppExecutorAdapter, MiniAppExecutorInvokeResult } from "./executor.ts";
import type { MiniAppLoadedBackendPackage } from "./package.ts";

export type MiniAppProviderInvokeRequest = {
  requestId: string;
  contextId: string;
  binding: import("@task-handoff/mini-app-protocol").MiniAppExecutionBinding;
  backend: MiniAppLoadedBackendPackage;
  method: MiniAppMethodDescriptor;
  input: unknown;
  capabilities: readonly MiniAppCapability[];
  timeoutMs: number;
  maxOutputBytes: number;
  stderr?(line: string): void;
  signal?: AbortSignal;
  hostCall(call: MiniAppHostCallFrame, signal?: AbortSignal): Promise<unknown>;
};

export type MiniAppProviderResult =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: string; message: string; path?: string; retryable?: boolean } };

export interface BackendExecutionProvider {
  readonly id: string;
  probe(): Promise<MiniAppProviderProbe>;
  invoke(request: MiniAppProviderInvokeRequest): Promise<MiniAppProviderResult>;
  cancel(requestId: string, binding: import("@task-handoff/mini-app-protocol").MiniAppExecutionBinding): Promise<void>;
  dispose?(): Promise<void>;
}

function normalizeExecutorResult(result: MiniAppExecutorInvokeResult): MiniAppProviderResult {
  if (!("error" in result)) return result;
  return {
    ok: false,
    error: {
      code: result.error.code,
      message: result.error.message,
      ...(result.error.path === undefined ? {} : { path: result.error.path }),
      retryable: result.error.retryable === true,
    },
  };
}

export class LocalExecutionProvider implements BackendExecutionProvider {
  readonly id: string;
  private readonly executors: Map<string, MiniAppExecutorAdapter>;

  constructor(options: { id?: string; executors: readonly MiniAppExecutorAdapter[] }) {
    this.id = MiniAppProviderIdSchema.parse(options.id || "local");
    this.executors = new Map(options.executors.map((adapter) => [adapter.engine, adapter]));
  }

  async probe(): Promise<MiniAppProviderProbe> {
    const engines = await Promise.all([...this.executors.values()].map((adapter) => adapter.probe()));
    const available = engines.some((engine) => engine.available);
    return MiniAppProviderProbeSchema.parse({
      providerId: this.id,
      available,
      engines,
      ...(available ? {} : { reason: "No local executor isolation probe passed." }),
    });
  }

  async invoke(request: MiniAppProviderInvokeRequest): Promise<MiniAppProviderResult> {
    const binding = MiniAppExecutionBindingSchema.parse(request.binding);
    if (binding.backendDigest !== request.backend.digest) {
      return {
        ok: false,
        error: {
          code: "version_mismatch",
          message: "The backend package does not match the execution binding.",
          retryable: false,
        },
      };
    }
    const adapter = this.executors.get(request.backend.manifest.runtime.engine);
    if (!adapter) {
      return {
        ok: false,
        error: { code: "engine_unavailable", message: `No local executor is registered for ${request.backend.manifest.runtime.engine}.`, retryable: false },
      };
    }
    if (adapter.abiVersion !== request.backend.manifest.runtime.abiVersion) {
      return {
        ok: false,
        error: { code: "version_mismatch", message: "The backend ABI is not supported by the local executor.", retryable: false },
      };
    }
    try {
      const result = await adapter.invoke({
        requestId: request.requestId,
        appId: binding.appId,
        revision: binding.revision,
        backend: request.backend,
        method: request.method,
        input: request.input,
        capabilities: request.capabilities,
        limits: {
          timeoutMs: request.timeoutMs,
          maxOutputBytes: request.maxOutputBytes,
          maxInputBytes: 1024 * 1024,
        },
        ...(request.stderr ? { stderr: request.stderr } : {}),
        ...(request.signal ? { signal: request.signal } : {}),
        hostCall: request.hostCall,
      });
      return normalizeExecutorResult(result);
    } catch (error) {
      return {
        ok: false,
        error: {
          code: error instanceof MiniAppProtocolError ? error.code : "provider_failed",
          message: error instanceof Error ? error.message : "The local Provider failed.",
          retryable: false,
        },
      };
    }
  }

  async cancel(_requestId: string, _binding: import("@task-handoff/mini-app-protocol").MiniAppExecutionBinding) {
    // Local invocations observe the AbortSignal passed to invoke().
  }

  async dispose() {
    await Promise.all([...this.executors.values()].map((adapter) => adapter.dispose?.()));
  }
}

export class MiniAppProviderRegistry {
  private readonly providers = new Map<string, BackendExecutionProvider>();
  private readonly probes = new Map<string, Promise<MiniAppProviderProbe>>();

  register(provider: BackendExecutionProvider) {
    MiniAppProviderIdSchema.parse(provider.id);
    if (this.providers.has(provider.id)) throw new Error(`Mini-app Provider ${provider.id} is already registered.`);
    this.providers.set(provider.id, provider);
    this.probes.delete(provider.id);
    return this;
  }

  get(providerId: string): BackendExecutionProvider | undefined {
    return this.providers.get(providerId);
  }

  async probe(providerId: string): Promise<MiniAppProviderProbe> {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new MiniAppProtocolError("provider_unavailable", `Mini-app Provider ${providerId} is not registered.`);
    }
    let probe = this.probes.get(providerId);
    if (!probe) {
      probe = provider.probe().then((value) => MiniAppProviderProbeSchema.parse(value));
      this.probes.set(providerId, probe);
    }
    return probe;
  }

  async dispose() {
    await Promise.all([...this.providers.values()].map((provider) => provider.dispose?.()));
    this.providers.clear();
    this.probes.clear();
  }
}
